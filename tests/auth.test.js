import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../server/app.js';
import { loadEnv } from '../server/config/env.js';
import { RefreshToken } from '../server/models/RefreshToken.js';
import { User } from '../server/models/User.js';

/**
 * Lightweight in-memory Mongoose-compatible store for fast, isolated HTTP integration tests.
 */
function createInMemoryModels() {
  const users = [];
  const refreshTokens = [];

  function cloneUser(doc, includePassword = false) {
    const copy = {
      ...doc,
      async save() {
        const idx = users.findIndex((u) => u._id === doc._id);
        if (idx !== -1) {
          users[idx] = { ...users[idx], ...copy };
        }
        return copy;
      },
    };
    if (!includePassword) {
      delete copy.passwordHash;
    }
    return copy;
  }

  const UserModel = {
    async create(data) {
      if (users.some((u) => u.username === data.username)) {
        const err = new Error('Duplicate key');
        err.code = 11000;
        err.keyPattern = { username: 1 };
        throw err;
      }
      if (users.some((u) => u.email === data.email)) {
        const err = new Error('Duplicate key');
        err.code = 11000;
        err.keyPattern = { email: 1 };
        throw err;
      }
      const now = new Date();
      const doc = {
        _id: crypto.randomBytes(12).toString('hex'),
        name: data.name,
        username: data.username,
        email: data.email,
        passwordHash: data.passwordHash,
        lastSeen: data.lastSeen ?? now,
        createdAt: now,
        updatedAt: now,
      };
      users.push(doc);
      return cloneUser(doc, false);
    },

    findOne(query) {
      const match = () =>
        users.find((u) => {
          if (query.$or) {
            return query.$or.some(
              (cond) =>
                (cond.username && u.username === cond.username) ||
                (cond.email && u.email === cond.email),
            );
          }
          if (query.username) return u.username === query.username;
          if (query.email) return u.email === query.email;
          return false;
        });

      const chain = {
        select(fields) {
          const includePassword = fields.includes('+passwordHash');
          const found = match();
          return Promise.resolve(found ? cloneUser(found, includePassword) : null);
        },
        then(resolve, reject) {
          const found = match();
          return Promise.resolve(found ? cloneUser(found, false) : null).then(
            resolve,
            reject,
          );
        },
      };
      return chain;
    },

    async findById(id) {
      const found = users.find((u) => String(u._id) === String(id));
      return found ? cloneUser(found, false) : null;
    },
  };

  const RefreshTokenModel = {
    async create(data) {
      const doc = {
        _id: crypto.randomBytes(12).toString('hex'),
        userId: String(data.userId),
        tokenHash: data.tokenHash,
        familyId: data.familyId,
        expiresAt: data.expiresAt,
        revokedAt: data.revokedAt ?? null,
        replacedByHash: data.replacedByHash ?? null,
        createdAt: new Date(),
      };
      refreshTokens.push(doc);
      return { ...doc };
    },

    async findOne(query) {
      const found = refreshTokens.find(
        (t) => !query.tokenHash || t.tokenHash === query.tokenHash,
      );
      return found ? { ...found } : null;
    },

    async findOneAndUpdate(query, update) {
      const idx = refreshTokens.findIndex((t) => {
        if (query.tokenHash && t.tokenHash !== query.tokenHash) return false;
        if (query.revokedAt === null && t.revokedAt !== null) return false;
        if (query.expiresAt?.$gt && !(t.expiresAt > query.expiresAt.$gt)) {
          return false;
        }
        return true;
      });
      if (idx === -1) return null;
      const before = { ...refreshTokens[idx] };
      refreshTokens[idx] = { ...refreshTokens[idx], ...update.$set };
      return before;
    },

    async updateMany(query, update) {
      let modifiedCount = 0;
      for (const token of refreshTokens) {
        if (query.familyId && token.familyId !== query.familyId) continue;
        if (query.revokedAt === null && token.revokedAt !== null) continue;
        Object.assign(token, update.$set);
        modifiedCount += 1;
      }
      return { modifiedCount };
    },

    _dump() {
      return refreshTokens;
    },
  };

  function reset() {
    users.length = 0;
    refreshTokens.length = 0;
  }

  return { UserModel, RefreshTokenModel, reset };
}

function extractCookieValue(setCookieHeaders, cookieName) {
  for (const header of setCookieHeaders) {
    if (header.startsWith(`${cookieName}=`)) {
      return header.split(';')[0];
    }
  }
  return null;
}

describe('Phase 1 Auth & Config', () => {
  const testEnv = loadEnv({
    NODE_ENV: 'test',
    PORT: '3000',
    CLIENT_ORIGIN: 'http://localhost:3000',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/connecta_test',
    JWT_ACCESS_SECRET: 'test-access-secret-with-at-least-32-chars',
    JWT_REFRESH_SECRET: 'test-refresh-secret-with-at-least-32-chars',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    BCRYPT_ROUNDS: '4',
  });

  const store = createInMemoryModels();
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp(testEnv, {
      UserModel: store.UserModel,
      RefreshTokenModel: store.RefreshTokenModel,
      rateLimitOverrides: {
        authLimit: 100,
        refreshLimit: 100,
      },
    });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    store.reset();
  });

  it('rejects weak or misconfigured environment variables', () => {
    assert.throws(
      () =>
        loadEnv({
          NODE_ENV: 'production',
          CLIENT_ORIGIN: '*',
          MONGODB_URI: 'mongodb://localhost/x',
          JWT_ACCESS_SECRET: 'a'.repeat(32),
          JWT_REFRESH_SECRET: 'b'.repeat(32),
        }),
      /CLIENT_ORIGIN/,
    );

    assert.throws(
      () =>
        loadEnv({
          NODE_ENV: 'production',
          CLIENT_ORIGIN: 'http://localhost:3000',
          MONGODB_URI: 'mongodb://localhost/x',
          JWT_ACCESS_SECRET: 'same-secret-32-chars-minimum-000',
          JWT_REFRESH_SECRET: 'same-secret-32-chars-minimum-000',
        }),
      /JWT_REFRESH_SECRET/,
    );
  });

  it('defines expected Mongoose User and RefreshToken schema constraints', () => {
    assert.equal(User.schema.path('passwordHash').options.select, false);
    assert.equal(User.schema.path('username').options.unique, true);
    assert.equal(User.schema.path('email').options.unique, true);
    assert.ok(User.schema.path('name'));
    assert.ok(User.schema.path('lastSeen'));

    const ttlIndex = RefreshToken.schema
      .indexes()
      .find(([keys]) => keys.expiresAt === 1);
    assert.equal(ttlIndex?.[1]?.expireAfterSeconds, 0);
  });

  it('signs up a user, sets httpOnly cookie, and hides passwordHash', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice',
        username: 'Alice_01',
        email: '  Alice@Example.COM ',
        password: 'StrongPassword123!',
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.data.accessToken);
    assert.equal(body.data.user.username, 'alice_01');
    assert.equal(body.data.user.email, 'alice@example.com');
    assert.equal(body.data.user.passwordHash, undefined);

    const setCookies = res.headers.getSetCookie();
    const refreshHeader = setCookies.find((c) => c.startsWith('connecta_refresh='));
    assert.ok(refreshHeader);
    assert.match(refreshHeader, /HttpOnly/i);
    assert.match(refreshHeader, /SameSite=Strict/i);
    assert.match(refreshHeader, /Path=\/api\/v1\/auth/i);
  });

  it('returns 400 VALIDATION_ERROR and 409 CONFLICT in API_CONTRACT format', async () => {
    const invalidRes = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '',
        username: 'a',
        email: 'not-an-email',
        password: '123',
      }),
    });

    assert.equal(invalidRes.status, 400);
    const invalidBody = await invalidRes.json();
    assert.equal(invalidBody.ok, false);
    assert.equal(invalidBody.error.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(invalidBody.error.details));
    assert.ok(invalidBody.error.requestId.startsWith('req_'));

    await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice',
        username: 'alice_01',
        email: 'alice@example.com',
        password: 'StrongPassword123!',
      }),
    });

    const dupRes = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice 2',
        username: 'alice_01',
        email: 'other@example.com',
        password: 'StrongPassword123!',
      }),
    });

    assert.equal(dupRes.status, 409);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.ok, false);
    assert.equal(dupBody.error.code, 'CONFLICT');
  });

  it('logs in via username or email and protects /me', async () => {
    await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bob',
        username: 'bob_02',
        email: 'bob@example.com',
        password: 'StrongPassword123!',
      }),
    });

    const badLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'bob_02',
        password: 'WrongPassword!',
      }),
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'BOB@example.com',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.ok(loginBody.data.accessToken);

    const unauthMe = await fetch(`${baseUrl}/api/v1/auth/me`);
    assert.equal(unauthMe.status, 401);

    const badTokenMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: 'Bearer not-a-valid-jwt' },
    });
    assert.equal(badTokenMe.status, 401);

    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${loginBody.data.accessToken}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.data.user.username, 'bob_02');
    assert.equal(meBody.data.user.passwordHash, undefined);
  });

  it('rotates refresh tokens and revokes token family on reuse', async () => {
    const signupRes = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Carol',
        username: 'carol_03',
        email: 'carol@example.com',
        password: 'StrongPassword123!',
      }),
    });

    const cookie1 = extractCookieValue(
      signupRes.headers.getSetCookie(),
      'connecta_refresh',
    );
    assert.ok(cookie1);

    const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    });
    assert.equal(refreshRes.status, 200);
    const refreshBody = await refreshRes.json();
    assert.ok(refreshBody.data.accessToken);

    const cookie2 = extractCookieValue(
      refreshRes.headers.getSetCookie(),
      'connecta_refresh',
    );
    assert.ok(cookie2);
    assert.notEqual(cookie2, cookie1);

    // Replaying old cookie1 must fail AND revoke the family (invalidating cookie2 too)
    const reuseRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    });
    assert.equal(reuseRes.status, 401);

    const compromisedRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie2 },
    });
    assert.equal(compromisedRes.status, 401);
  });

  it('revokes refresh session and clears cookie on logout', async () => {
    const signupRes = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Dave',
        username: 'dave_04',
        email: 'dave@example.com',
        password: 'StrongPassword123!',
      }),
    });
    const cookie = extractCookieValue(
      signupRes.headers.getSetCookie(),
      'connecta_refresh',
    );

    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(logoutRes.status, 200);
    const logoutBody = await logoutRes.json();
    assert.equal(logoutBody.data.loggedOut, true);

    const afterLogout = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(afterLogout.status, 401);
  });

  it('enforces rate limit on auth routes', async () => {
    const limitedStore = createInMemoryModels();
    const limitedApp = createApp(testEnv, {
      UserModel: limitedStore.UserModel,
      RefreshTokenModel: limitedStore.RefreshTokenModel,
      rateLimitOverrides: {
        authLimit: 3,
        refreshLimit: 20,
      },
    });
    const limitedServer = http.createServer(limitedApp);
    await new Promise((resolve) => limitedServer.listen(0, '127.0.0.1', resolve));
    const limitedUrl = `http://127.0.0.1:${limitedServer.address().port}`;

    try {
      let lastRes;
      for (let i = 0; i < 4; i += 1) {
        lastRes = await fetch(`${limitedUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: 'missing_user',
            password: 'WrongPassword123!',
          }),
        });
      }

      assert.equal(lastRes.status, 429);
      const body = await lastRes.json();
      assert.equal(body.ok, false);
      assert.equal(body.error.code, 'RATE_LIMITED');
    } finally {
      await new Promise((resolve) => limitedServer.close(resolve));
    }
  });
});
