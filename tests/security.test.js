import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { io as createClient } from 'socket.io-client';
import { createServerApp } from '../server/app.js';
import { loadEnv } from '../server/config/env.js';

function newObjectId() {
  return crypto.randomBytes(12).toString('hex');
}

function createInMemorySecurityStore() {
  const users = [];
  const refreshTokens = [];
  const conversations = [];
  const messages = [];

  function matchCondition(doc, query) {
    for (const [key, cond] of Object.entries(query)) {
      if (key === '$or') {
        if (!cond.some((sub) => matchCondition(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond && typeof cond === 'object' && !(cond instanceof Date) && !(cond instanceof RegExp)) {
        if ('$ne' in cond && String(val) === String(cond.$ne)) return false;
        if ('$in' in cond && !cond.$in.some((i) => String(i) === String(val))) return false;
        if ('$lte' in cond && !(String(val) <= String(cond.$lte))) return false;
        if ('$gt' in cond && !(val > cond.$gt)) return false;
      } else if (Array.isArray(val)) {
        if (!val.some((i) => String(i) === String(cond))) return false;
      } else if (String(val) !== String(cond)) {
        return false;
      }
    }
    return true;
  }

  function makeChain(rowsFn) {
    let limitN = null;
    const chain = {
      sort() {
        return chain;
      },
      limit(n) {
        limitN = n;
        return chain;
      },
      then(resolve, reject) {
        let rows = [...rowsFn()];
        if (limitN !== null) rows = rows.slice(0, limitN);
        return Promise.resolve(rows).then(resolve, reject);
      },
    };
    return chain;
  }

  const UserModel = {
    async create(data) {
      const now = new Date();
      const doc = { _id: newObjectId(), ...data, createdAt: now, updatedAt: now };
      users.push(doc);
      return { ...doc };
    },
    findOne(query) {
      const findMatch = () => users.find((u) => matchCondition(u, query)) ?? null;
      return {
        select() {
          const found = findMatch();
          if (!found) return Promise.resolve(null);
          const copy = { ...found, save: async () => copy };
          return Promise.resolve(copy);
        },
        then(resolve, reject) {
          const found = findMatch();
          return Promise.resolve(found ? { ...found } : null).then(resolve, reject);
        },
      };
    },
    async findById(id) {
      const found = users.find((u) => String(u._id) === String(id));
      return found ? { ...found } : null;
    },
    async findByIdAndUpdate(id, update) {
      const found = users.find((u) => String(u._id) === String(id));
      if (!found) return null;
      Object.assign(found, update.$set);
      return { ...found };
    },
    find(query) {
      return makeChain(() => users.filter((u) => matchCondition(u, query)).map((u) => ({ ...u })));
    },
  };

  const RefreshTokenModel = {
    async create(data) {
      const doc = { _id: newObjectId(), ...data, revokedAt: null, replacedByHash: null };
      refreshTokens.push(doc);
      return { ...doc };
    },
    async findOne(query) {
      return refreshTokens.find((t) => matchCondition(t, query)) ?? null;
    },
    async findOneAndUpdate(query, update) {
      const found = refreshTokens.find((t) => matchCondition(t, query));
      if (!found) return null;
      const before = { ...found };
      Object.assign(found, update.$set);
      return before;
    },
    async updateMany() {
      return { modifiedCount: 0 };
    },
  };

  const ConversationModel = {
    async create(data) {
      const now = new Date();
      const doc = {
        _id: newObjectId(),
        participants: data.participants.map(String),
        pairKey: data.pairKey,
        lastMessage: null,
        lastMessageAt: null,
        createdAt: now,
        updatedAt: now,
      };
      conversations.push(doc);
      return { ...doc };
    },
    async findOne(query) {
      const found = conversations.find((c) => matchCondition(c, query));
      return found ? { ...found } : null;
    },
    async findById(id) {
      const found = conversations.find((c) => String(c._id) === String(id));
      return found ? { ...found } : null;
    },
    async findByIdAndUpdate(id, update) {
      const found = conversations.find((c) => String(c._id) === String(id));
      if (!found) return null;
      Object.assign(found, update.$set, { updatedAt: new Date() });
      return { ...found };
    },
    find(query) {
      return makeChain(() =>
        conversations.filter((c) => matchCondition(c, query)).map((c) => ({ ...c })),
      );
    },
  };

  let seq = 1;
  const MessageModel = {
    async create(data) {
      if (
        messages.some(
          (m) =>
            String(m.senderId) === String(data.senderId) &&
            m.clientId === data.clientId,
        )
      ) {
        const err = new Error('Duplicate senderId + clientId');
        err.code = 11000;
        throw err;
      }
      const now = new Date();
      const doc = {
        _id: String(seq++).padStart(24, '0'),
        conversationId: String(data.conversationId),
        senderId: String(data.senderId),
        clientId: data.clientId,
        content: data.content,
        status: data.status ?? 'sent',
        deliveredAt: null,
        readAt: null,
        createdAt: now,
        updatedAt: now,
      };
      messages.push(doc);
      return { ...doc };
    },
    async findById(id) {
      const found = messages.find((m) => String(m._id) === String(id));
      return found ? { ...found } : null;
    },
    async findOne(query) {
      const found = messages.find((m) => matchCondition(m, query));
      return found ? { ...found } : null;
    },
    find(query) {
      return makeChain(() =>
        messages.filter((m) => matchCondition(m, query)).map((m) => ({ ...m })),
      );
    },
    async updateMany(query, update) {
      let modifiedCount = 0;
      for (const msg of messages) {
        if (matchCondition(msg, query)) {
          Object.assign(msg, update.$set);
          modifiedCount += 1;
        }
      }
      return { modifiedCount };
    },
    async aggregate() {
      return [];
    },
    _count() {
      return messages.length;
    },
  };

  function reset() {
    users.length = 0;
    refreshTokens.length = 0;
    conversations.length = 0;
    messages.length = 0;
    seq = 1;
  }

  return {
    UserModel,
    RefreshTokenModel,
    ConversationModel,
    MessageModel,
    reset,
  };
}

function emitAck(socket, eventName, payload) {
  return new Promise((resolve) => {
    socket.emit(eventName, payload, (response) => resolve(response));
  });
}

async function connectSocket(baseUrl, token) {
  const socket = createClient(baseUrl, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

describe('Phase 4 Hardening, Railway Prep & Access Control', () => {
  const store = createInMemorySecurityStore();
  let tempPublicDir;
  let httpServer;
  let io;
  let baseUrl;
  const openSockets = [];

  const prodProxyEnv = loadEnv({
    NODE_ENV: 'production',
    PORT: '3000',
    TRUST_PROXY: '1',
    CLIENT_ORIGIN: 'https://connecta.up.railway.app,http://localhost:3000',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/connecta_test',
    JWT_ACCESS_SECRET: 'test-access-secret-with-at-least-32-chars',
    JWT_REFRESH_SECRET: 'test-refresh-secret-with-at-least-32-chars',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    BCRYPT_ROUNDS: '10',
  });

  async function signup(name, username, email, headers = {}) {
    const res = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        name,
        username,
        email,
        password: 'StrongPassword123!',
      }),
    });
    return { res, body: await res.json() };
  }

  before(async () => {
    tempPublicDir = await fs.mkdtemp(path.join(os.tmpdir(), 'connecta-public-'));
    await fs.writeFile(path.join(tempPublicDir, 'index.html'), '<h1>Connecta</h1>');

    const built = createServerApp(prodProxyEnv, {
      ...store,
      publicDir: tempPublicDir,
      rateLimitOverrides: { authLimit: 3, refreshLimit: 50, messageLimit: 50 },
      socketRateLimits: {
        'message:send': { windowMs: 10_000, limit: 3 },
        'typing:start': { windowMs: 10_000, limit: 2 },
      },
    });
    httpServer = built.httpServer;
    io = built.io;
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  });

  after(async () => {
    for (const s of openSockets) s.disconnect();
    io.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await fs.rm(tempPublicDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    while (openSockets.length > 0) {
      openSockets.pop().disconnect();
    }
    store.reset();
  });

  it('validates CORS allowlist env parsing and rejects invalid origins', () => {
    assert.deepEqual(prodProxyEnv.allowedOrigins, [
      'https://connecta.up.railway.app',
      'http://localhost:3000',
    ]);
    assert.equal(prodProxyEnv.trustProxy, 1);

    assert.throws(
      () =>
        loadEnv({
          NODE_ENV: 'production',
          CLIENT_ORIGIN: 'https://good.example.com/',
          MONGODB_URI: 'mongodb://localhost/x',
          JWT_ACCESS_SECRET: 'a'.repeat(32),
          JWT_REFRESH_SECRET: 'b'.repeat(32),
        }),
      /Invalid CORS origin/,
    );
  });

  it('exposes GET /health, helmet headers, CORS allowlist, and serves public/', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.data.status, 'ok');
    assert.ok(healthRes.headers.get('x-content-type-options'));
    assert.ok(healthRes.headers.get('content-security-policy')?.includes('wss:'));

    // Allowed CORS origin
    const allowedCors = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://connecta.up.railway.app' },
    });
    assert.equal(allowedCors.status, 200);
    assert.equal(
      allowedCors.headers.get('access-control-allow-origin'),
      'https://connecta.up.railway.app',
    );

    // Disallowed CORS origin returns 403 error envelope (not 500)
    const blockedCors = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(blockedCors.status, 403);
    const blockedBody = await blockedCors.json();
    assert.equal(blockedBody.ok, false);
    assert.equal(blockedBody.error.code, 'FORBIDDEN');

    // Serves static files from public/ on the same service
    const staticRes = await fetch(`${baseUrl}/`);
    assert.equal(staticRes.status, 200);
    assert.match(await staticRes.text(), /Connecta/);

    // Missing API route still returns JSON 404
    const api404 = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    assert.equal(api404.status, 404);
    assert.equal((await api404.json()).error.code, 'NOT_FOUND');
  });

  it('honors trust proxy for Secure cookies and per-client rate limiting', async () => {
    // Behind Railway proxy (X-Forwarded-Proto: https), refresh cookie gets Secure flag
    const { res: r1 } = await signup('Alice', 'alice_01', 'alice@example.com', {
      'X-Forwarded-For': '203.0.113.10',
      'X-Forwarded-Proto': 'https',
    });
    assert.equal(r1.status, 201);
    const refreshCookie = r1.headers
      .getSetCookie()
      .find((c) => c.startsWith('connecta_refresh='));
    assert.ok(refreshCookie);
    assert.match(refreshCookie, /Secure/i);
    assert.match(refreshCookie, /HttpOnly/i);

    // Rate limit 3 applies to 203.0.113.10 without blocking 203.0.113.20
    await signup('A2', 'alice_02', 'a2@example.com', {
      'X-Forwarded-For': '203.0.113.10',
    });
    await signup('A3', 'alice_03', 'a3@example.com', {
      'X-Forwarded-For': '203.0.113.10',
    });
    const { res: limitedRes } = await signup('A4', 'alice_04', 'a4@example.com', {
      'X-Forwarded-For': '203.0.113.10',
    });
    assert.equal(limitedRes.status, 429);

    const { res: otherIpRes } = await signup('Bob', 'bob_01', 'bob@example.com', {
      'X-Forwarded-For': '203.0.113.20',
    });
    assert.equal(otherIpRes.status, 201);
  });

  it('enforces message length limit, oversized JSON 413, access control, duplicate clientId, and socket rate limits', async () => {
    const { body: a } = await signup('Alice', 'alice_10', 'a10@example.com', {
      'X-Forwarded-For': '198.51.100.1',
    });
    const { body: b } = await signup('Bob', 'bob_10', 'b10@example.com', {
      'X-Forwarded-For': '198.51.100.2',
    });
    const { body: c } = await signup('Carol', 'carol_10', 'c10@example.com', {
      'X-Forwarded-For': '198.51.100.3',
    });
    const alice = a.data;
    const bob = b.data;
    const carol = c.data;

    const conv1Res = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.accessToken}`,
      },
      body: JSON.stringify({ participantId: bob.user.id }),
    });
    const conv1Id = (await conv1Res.json()).data.conversation.id;

    const conv2Res = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.accessToken}`,
      },
      body: JSON.stringify({ participantId: carol.user.id }),
    });
    const conv2Id = (await conv2Res.json()).data.conversation.id;

    // Oversized JSON body -> 413 PAYLOAD_TOO_LARGE
    const hugeBodyRes = await fetch(
      `${baseUrl}/api/v1/conversations/${conv1Id}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alice.accessToken}`,
        },
        body: JSON.stringify({ clientId: 'huge', content: 'x'.repeat(20_000) }),
      },
    );
    assert.equal(hugeBodyRes.status, 413);
    assert.equal((await hugeBodyRes.json()).error.code, 'PAYLOAD_TOO_LARGE');

    // Message length > 4000 chars rejected on REST
    const tooLongRest = await fetch(
      `${baseUrl}/api/v1/conversations/${conv1Id}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alice.accessToken}`,
        },
        body: JSON.stringify({ clientId: 'long-rest', content: 'a'.repeat(4001) }),
      },
    );
    assert.equal(tooLongRest.status, 400);
    assert.equal((await tooLongRest.json()).error.code, 'VALIDATION_ERROR');

    // Cross-channel duplicate clientId: Socket send then REST retry returns 200 same message
    const aliceSocket = await connectSocket(baseUrl, alice.accessToken);
    const carolSocket = await connectSocket(baseUrl, carol.accessToken);
    openSockets.push(aliceSocket, carolSocket);

    const tooLongSocket = await emitAck(aliceSocket, 'message:send', {
      conversationId: conv1Id,
      clientId: 'long-sock',
      content: 'a'.repeat(4001),
    });
    assert.equal(tooLongSocket.ok, false);
    assert.equal(tooLongSocket.error.code, 'VALIDATION_ERROR');

    const okSend = await emitAck(aliceSocket, 'message:send', {
      conversationId: conv1Id,
      clientId: 'shared-client-id-1',
      content: 'Exact 4000 ok: ' + 'z'.repeat(3985),
    });
    assert.equal(okSend.ok, true);

    const restDup = await fetch(
      `${baseUrl}/api/v1/conversations/${conv1Id}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alice.accessToken}`,
        },
        body: JSON.stringify({
          clientId: 'shared-client-id-1',
          content: 'Ignored retry',
        }),
      },
    );
    assert.equal(restDup.status, 200);
    assert.equal((await restDup.json()).data.message.id, okSend.data.message.id);

    // Reusing same clientId in a DIFFERENT conversation -> 409 CONFLICT
    const crossConvDup = await emitAck(aliceSocket, 'message:send', {
      conversationId: conv2Id,
      clientId: 'shared-client-id-1',
      content: 'Wrong conversation',
    });
    assert.equal(crossConvDup.ok, false);
    assert.equal(crossConvDup.error.code, 'CONFLICT');

    // Access control: Carol cannot send or read conv1 over Socket.IO
    const forbiddenSend = await emitAck(carolSocket, 'message:send', {
      conversationId: conv1Id,
      clientId: 'carol-intrude',
      content: 'Intrusion',
    });
    assert.equal(forbiddenSend.ok, false);
    assert.equal(forbiddenSend.error.code, 'FORBIDDEN');

    // Socket rate limit on typing:start (limit 2)
    assert.equal((await emitAck(aliceSocket, 'typing:start', { conversationId: conv1Id })).ok, true);
    assert.equal((await emitAck(aliceSocket, 'typing:start', { conversationId: conv1Id })).ok, true);
    const rateLimitedTyping = await emitAck(aliceSocket, 'typing:start', {
      conversationId: conv1Id,
    });
    assert.equal(rateLimitedTyping.ok, false);
    assert.equal(rateLimitedTyping.error.code, 'RATE_LIMITED');
  });
});
