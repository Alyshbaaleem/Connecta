import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { io as createClient } from 'socket.io-client';
import { createServerApp } from '../server/app.js';
import { loadEnv } from '../server/config/env.js';
import { Conversation } from '../server/models/Conversation.js';
import { Message } from '../server/models/Message.js';

function newObjectId() {
  return crypto.randomBytes(12).toString('hex');
}

/**
 * In-memory Mongoose-compatible store covering User, RefreshToken, Conversation, and Message.
 */
function createInMemoryChatStore() {
  const users = [];
  const refreshTokens = [];
  const conversations = [];
  const messages = [];
  let failNextMessageCreate = false;
  let conversationFindDelayMs = 0;

  function compareSortField(aVal, bVal, dir) {
    if (aVal === null && bVal === null) return 0;
    if (aVal === null) return dir === -1 ? 1 : -1;
    if (bVal === null) return dir === -1 ? -1 : 1;

    const av = aVal instanceof Date ? aVal.getTime() : String(aVal ?? '');
    const bv = bVal instanceof Date ? bVal.getTime() : String(bVal ?? '');
    if (av < bv) return dir === -1 ? 1 : -1;
    if (av > bv) return dir === -1 ? -1 : 1;
    return 0;
  }

  function makeQueryChain(getRows, getDelayMs = () => 0) {
    let sortSpec = null;
    let limitCount = null;
    const chain = {
      sort(spec) {
        sortSpec = spec;
        return chain;
      },
      limit(n) {
        limitCount = n;
        return chain;
      },
      select() {
        return chain;
      },
      async then(resolve, reject) {
        try {
          const delay = getDelayMs();
          if (delay > 0) {
            await new Promise((r) => setTimeout(r, delay));
          }
          let rows = [...getRows()];
          if (sortSpec) {
            const entries = Object.entries(sortSpec);
            rows.sort((a, b) => {
              for (const [key, dir] of entries) {
                const cmp = compareSortField(a[key] ?? null, b[key] ?? null, dir);
                if (cmp !== 0) return cmp;
              }
              return 0;
            });
          }
          if (limitCount !== null) {
            rows = rows.slice(0, limitCount);
          }
          resolve(rows);
        } catch (err) {
          reject(err);
        }
      },
    };
    return chain;
  }

  function matchCondition(doc, query) {
    for (const [key, cond] of Object.entries(query)) {
      if (key === '$or') {
        const matched = cond.some((sub) => matchCondition(doc, sub));
        if (!matched) return false;
        continue;
      }
      const val = doc[key];
      if (cond && typeof cond === 'object' && !(cond instanceof Date) && !(cond instanceof RegExp)) {
        if ('$ne' in cond && String(val) === String(cond.$ne)) return false;
        if ('$in' in cond && !cond.$in.some((item) => String(item) === String(val))) return false;
        if ('$lt' in cond) {
          const cmp =
            cond.$lt instanceof Date
              ? val instanceof Date && val.getTime() < cond.$lt.getTime()
              : String(val) < String(cond.$lt);
          if (!cmp) return false;
        }
        if ('$lte' in cond) {
          const cmp =
            cond.$lte instanceof Date
              ? val instanceof Date && val.getTime() <= cond.$lte.getTime()
              : String(val) <= String(cond.$lte);
          if (!cmp) return false;
        }
        if ('$gt' in cond) {
          const cmp =
            cond.$gt instanceof Date
              ? val instanceof Date && val.getTime() > cond.$gt.getTime()
              : String(val) > String(cond.$gt);
          if (!cmp) return false;
        }
      } else if (cond instanceof Date) {
        if (!(val instanceof Date) || val.getTime() !== cond.getTime()) return false;
      } else if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (cond instanceof RegExp) {
        if (!cond.test(String(val ?? ''))) return false;
      } else if (Array.isArray(val)) {
        if (!val.some((item) => String(item) === String(cond))) return false;
      } else if (String(val) !== String(cond)) {
        return false;
      }
    }
    return true;
  }

  const UserModel = {
    async create(data) {
      if (users.some((u) => u.username === data.username || u.email === data.email)) {
        const err = new Error('Duplicate key');
        err.code = 11000;
        throw err;
      }
      const now = new Date();
      const doc = {
        _id: newObjectId(),
        name: data.name,
        username: data.username,
        email: data.email,
        passwordHash: data.passwordHash,
        lastSeen: data.lastSeen ?? now,
        createdAt: now,
        updatedAt: now,
      };
      users.push(doc);
      return { ...doc };
    },
    findOne(query) {
      const findMatch = () => users.find((u) => matchCondition(u, query)) ?? null;
      return {
        select(fields) {
          const found = findMatch();
          if (!found) return Promise.resolve(null);
          const copy = { ...found };
          if (!fields.includes('+passwordHash')) delete copy.passwordHash;
          copy.save = async () => {
            Object.assign(found, copy);
            return copy;
          };
          return Promise.resolve(copy);
        },
        then(resolve, reject) {
          const found = findMatch();
          if (!found) return Promise.resolve(null).then(resolve, reject);
          const copy = { ...found };
          delete copy.passwordHash;
          return Promise.resolve(copy).then(resolve, reject);
        },
      };
    },
    async findById(id) {
      const found = users.find((u) => String(u._id) === String(id));
      if (!found) return null;
      const copy = { ...found };
      delete copy.passwordHash;
      return copy;
    },
    async findByIdAndUpdate(id, update) {
      const found = users.find((u) => String(u._id) === String(id));
      if (!found) return null;
      Object.assign(found, update.$set);
      return { ...found };
    },
    find(query) {
      return makeQueryChain(() =>
        users.filter((u) => matchCondition(u, query)).map((u) => {
          const copy = { ...u };
          delete copy.passwordHash;
          return copy;
        }),
      );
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
    async updateMany(query, update) {
      let modifiedCount = 0;
      for (const token of refreshTokens) {
        if (matchCondition(token, query)) {
          Object.assign(token, update.$set);
          modifiedCount += 1;
        }
      }
      return { modifiedCount };
    },
  };

  const ConversationModel = {
    async create(data) {
      if (conversations.some((c) => c.pairKey === data.pairKey)) {
        const err = new Error('Duplicate pairKey');
        err.code = 11000;
        throw err;
      }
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
      return makeQueryChain(
        () => conversations.filter((c) => matchCondition(c, query)).map((c) => ({ ...c })),
        () => conversationFindDelayMs,
      );
    },
    _setTimestamps(id, { lastMessageAt, updatedAt }) {
      const found = conversations.find((c) => String(c._id) === String(id));
      if (found) {
        if (lastMessageAt !== undefined) found.lastMessageAt = lastMessageAt;
        if (updatedAt !== undefined) found.updatedAt = updatedAt;
      }
    },
    _setFindDelay(ms) {
      conversationFindDelayMs = ms;
    },
  };

  // Monotonic hex counter ensures ObjectId lexicographical ordering matches creation order.
  let msgSeq = 1;

  const MessageModel = {
    async create(data) {
      if (failNextMessageCreate) {
        failNextMessageCreate = false;
        throw new Error('Simulated DB write failure');
      }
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
      const seqHex = String(msgSeq++).padStart(24, '0');
      const doc = {
        _id: seqHex,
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
      return makeQueryChain(() =>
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
    async aggregate(pipeline) {
      const match = pipeline.find((s) => s.$match)?.$match ?? {};
      const counts = new Map();
      for (const msg of messages) {
        if (!matchCondition(msg, match)) continue;
        const key = String(msg.conversationId);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return Array.from(counts.entries()).map(([id, count]) => ({ _id: id, count }));
    },
    _count() {
      return messages.length;
    },
    _failNextCreate() {
      failNextMessageCreate = true;
    },
  };

  function reset() {
    users.length = 0;
    refreshTokens.length = 0;
    conversations.length = 0;
    messages.length = 0;
    failNextMessageCreate = false;
    conversationFindDelayMs = 0;
    msgSeq = 1;
  }

  return {
    UserModel,
    RefreshTokenModel,
    ConversationModel,
    MessageModel,
    reset,
  };
}

function waitForEvent(socket, eventName, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);

    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }

    socket.once(eventName, onEvent);
  });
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

describe('Phase 2 & 3 Chat REST + Socket.IO', () => {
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

  const store = createInMemoryChatStore();
  let httpServer;
  let io;
  let baseUrl;
  const openSockets = [];

  async function signupUser(name, username, email) {
    const res = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        username,
        email,
        password: 'StrongPassword123!',
      }),
    });
    const body = await res.json();
    return { token: body.data.accessToken, user: body.data.user };
  }

  before(async () => {
    const built = createServerApp(testEnv, {
      ...store,
      rateLimitOverrides: { authLimit: 100, refreshLimit: 100, messageLimit: 100 },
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
  });

  beforeEach(() => {
    while (openSockets.length > 0) {
      openSockets.pop().disconnect();
    }
    store.reset();
  });

  it('defines expected Mongoose Conversation and Message unique indexes', () => {
    const pairIndex = Conversation.schema.path('pairKey').options.unique;
    assert.equal(pairIndex, true);

    const dedupIndex = Message.schema
      .indexes()
      .find(([keys]) => keys.senderId === 1 && keys.clientId === 1);
    assert.equal(dedupIndex?.[1]?.unique, true);
  });

  it('supports user search, 1-to-1 conversation deduplication, and participant auth', async () => {
    const alice = await signupUser('Alice', 'alice_01', 'alice@example.com');
    const bob = await signupUser('Bob', 'bob_02', 'bob@example.com');
    const carol = await signupUser('Carol', 'carol_03', 'carol@example.com');

    const searchRes = await fetch(`${baseUrl}/api/v1/users/search?q=bo`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(searchRes.status, 200);
    const searchBody = await searchRes.json();
    assert.equal(searchBody.data.users.length, 1);
    assert.equal(searchBody.data.users[0].username, 'bob_02');
    assert.equal(searchBody.data.users[0].email, undefined);

    // Self-chat must fail
    const selfRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ participantId: alice.user.id }),
    });
    assert.equal(selfRes.status, 400);

    // First creation -> 201; second find-or-create (even reversed) -> 200 same ID
    const createRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ participantId: bob.user.id }),
    });
    assert.equal(createRes.status, 201);
    const convId = (await createRes.json()).data.conversation.id;

    const dupRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bob.token}`,
      },
      body: JSON.stringify({ participantId: alice.user.id }),
    });
    assert.equal(dupRes.status, 200);
    assert.equal((await dupRes.json()).data.conversation.id, convId);

    // Non-participant Carol must receive 403 FORBIDDEN
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/conversations/${convId}`, {
      headers: { Authorization: `Bearer ${carol.token}` },
    });
    assert.equal(forbiddenRes.status, 403);
  });

  it('rejects unauthenticated Socket.IO connections', async () => {
    const badSocket = createClient(baseUrl, {
      auth: { token: 'invalid-jwt' },
      transports: ['websocket'],
      reconnection: false,
    });

    const err = await new Promise((resolve) => {
      badSocket.once('connect_error', resolve);
    });
    assert.equal(err.message, 'UNAUTHORIZED');
    assert.equal(err.data?.code, 'UNAUTHORIZED');
    badSocket.disconnect();
  });

  it('saves before emit, deduplicates senderId + clientId, and enforces delivery/read rules', async () => {
    const alice = await signupUser('Alice', 'alice_01', 'alice@example.com');
    const bob = await signupUser('Bob', 'bob_02', 'bob@example.com');

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ participantId: bob.user.id }),
    });
    const convId = (await convRes.json()).data.conversation.id;

    const aliceTab1 = await connectSocket(baseUrl, alice.token);
    const aliceTab2 = await connectSocket(baseUrl, alice.token);
    const bobSocket = await connectSocket(baseUrl, bob.token);
    openSockets.push(aliceTab1, aliceTab2, bobSocket);

    // 1. If DB save fails, ack returns error and Bob NEVER gets message:new
    let bobReceivedOnFail = false;
    bobSocket.once('message:new', () => {
      bobReceivedOnFail = true;
    });
    store.MessageModel._failNextCreate();
    const failAck = await emitAck(aliceTab1, 'message:send', {
      conversationId: convId,
      clientId: 'client-fail-1',
      content: 'Should not emit',
    });
    assert.equal(failAck.ok, false);
    assert.equal(bobReceivedOnFail, false);

    // 2. Normal send: saved first, emitted to Bob & Alice's tab 2, stays 'sent' until Bob confirms
    const bobNewPromise = waitForEvent(bobSocket, 'message:new');
    const tab2NewPromise = waitForEvent(aliceTab2, 'message:new');
    const sendAck = await emitAck(aliceTab1, 'message:send', {
      conversationId: convId,
      clientId: 'client-msg-1',
      content: 'Hello Bob',
    });

    assert.equal(sendAck.ok, true);
    assert.equal(sendAck.data.message.status, 'sent');
    assert.equal(store.MessageModel._count(), 1);

    const [bobNew, tab2New] = await Promise.all([bobNewPromise, tab2NewPromise]);
    assert.equal(bobNew.message.id, sendAck.data.message.id);
    assert.equal(tab2New.message.id, sendAck.data.message.id);
    assert.equal(bobNew.message.status, 'sent');

    // 3. Duplicate (senderId, clientId) retry returns existing message and creates no duplicate
    const retryAck = await emitAck(aliceTab1, 'message:send', {
      conversationId: convId,
      clientId: 'client-msg-1',
      content: 'Hello Bob',
    });
    assert.equal(retryAck.ok, true);
    assert.equal(retryAck.data.message.id, sendAck.data.message.id);
    assert.equal(store.MessageModel._count(), 1);

    // 4. Delivered ONLY on receiver confirmation
    const deliveredStatusPromise = waitForEvent(aliceTab1, 'message:status');
    const delivAck = await emitAck(bobSocket, 'message:delivered', {
      conversationId: convId,
      messageIds: [sendAck.data.message.id],
    });
    assert.equal(delivAck.ok, true);
    assert.equal(delivAck.data.updatedCount, 1);

    const delivStatus = await deliveredStatusPromise;
    assert.equal(delivStatus.status, 'delivered');
    assert.deepEqual(delivStatus.messageIds, [sendAck.data.message.id]);

    // 5. Read ONLY when chat is opened (explicit message:read)
    const readStatusPromise = waitForEvent(aliceTab1, 'message:status');
    const readAck = await emitAck(bobSocket, 'message:read', {
      conversationId: convId,
      upToMessageId: sendAck.data.message.id,
    });
    assert.equal(readAck.ok, true);
    assert.equal(readAck.data.updatedCount, 1);

    const readStatus = await readStatusPromise;
    assert.equal(readStatus.status, 'read');
    assert.equal(readStatus.upToMessageId, sendAck.data.message.id);
  });

  it('tracks multi-tab presence scoped to conversation partners and relays typing', async () => {
    const alice = await signupUser('Alice', 'alice_01', 'alice@example.com');
    const bob = await signupUser('Bob', 'bob_02', 'bob@example.com');
    const carol = await signupUser('Carol', 'carol_03', 'carol@example.com');

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ participantId: bob.user.id }),
    });
    const convId = (await convRes.json()).data.conversation.id;

    const bobSocket = await connectSocket(baseUrl, bob.token);
    const carolSocket = await connectSocket(baseUrl, carol.token);
    openSockets.push(bobSocket, carolSocket);

    const bobEvents = [];
    const carolEvents = [];
    bobSocket.on('presence:update', (p) => bobEvents.push(p));
    carolSocket.on('presence:update', (p) => carolEvents.push(p));

    // Alice opens tab 1 -> Bob gets online, Carol gets nothing
    const aliceTab1 = await connectSocket(baseUrl, alice.token);
    openSockets.push(aliceTab1);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(bobEvents.length, 1);
    assert.equal(bobEvents[0].userId, alice.user.id);
    assert.equal(bobEvents[0].isOnline, true);
    assert.equal(carolEvents.length, 0);

    // Alice opens tab 2 -> no duplicate online broadcast
    const aliceTab2 = await connectSocket(baseUrl, alice.token);
    openSockets.push(aliceTab2);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bobEvents.length, 1);

    // Typing indicator relayed only to Bob
    const typingPromise = waitForEvent(bobSocket, 'typing:update');
    const typingAck = await emitAck(aliceTab1, 'typing:start', {
      conversationId: convId,
    });
    assert.equal(typingAck.ok, true);
    const typingUpdate = await typingPromise;
    assert.equal(typingUpdate.isTyping, true);
    assert.equal(typingUpdate.userId, alice.user.id);

    // Alice closes tab 1 -> still online via tab 2
    aliceTab1.disconnect();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bobEvents.length, 1);

    // Alice closes tab 2 -> transitions to offline
    aliceTab2.disconnect();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bobEvents.length, 2);
    assert.equal(bobEvents[1].isOnline, false);
    assert.ok(bobEvents[1].lastSeen);
  });

  it('syncs missed messages on reconnect without auto-marking delivered', async () => {
    const alice = await signupUser('Alice', 'alice_01', 'alice@example.com');
    const bob = await signupUser('Bob', 'bob_02', 'bob@example.com');

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ participantId: bob.user.id }),
    });
    const convId = (await convRes.json()).data.conversation.id;

    // Alice sends two messages via REST while Bob is offline
    const m1Res = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ clientId: 'offline-1', content: 'Msg 1' }),
    });
    assert.equal(m1Res.status, 201);
    const m1 = (await m1Res.json()).data.message;

    const m2Res = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ clientId: 'offline-2', content: 'Msg 2' }),
    });
    assert.equal(m2Res.status, 201);

    // Bob connects and syncs missed messages after m1.id
    const bobSocket = await connectSocket(baseUrl, bob.token);
    openSockets.push(bobSocket);

    const syncAck = await emitAck(bobSocket, 'messages:sync', { after: m1.id });
    assert.equal(syncAck.ok, true);
    assert.equal(syncAck.data.messages.length, 1);
    assert.equal(syncAck.data.messages[0].content, 'Msg 2');
    // Must remain 'sent' until Bob explicitly confirms delivery
    assert.equal(syncAck.data.messages[0].status, 'sent');
  });

  it('handles immediate message:send on connect and prevents stale online broadcast when getPartnerIds is slow', async () => {
    const alice = await signupUser('Alice', 'alice_01', 'alice@example.com');
    const bob = await signupUser('Bob', 'bob_02', 'bob@example.com');

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ participantId: bob.user.id }),
    });
    const convId = (await convRes.json()).data.conversation.id;

    const bobSocket = await connectSocket(baseUrl, bob.token);
    openSockets.push(bobSocket);

    const bobPresenceEvents = [];
    bobSocket.on('presence:update', (p) => bobPresenceEvents.push(p));

    // Artificially slow getPartnerIds so broadcastPresence is still pending on connect
    store.ConversationModel._setFindDelay(120);

    // 1. Emit message:send immediately inside the connect callback without waiting
    const bobMsgPromise = waitForEvent(bobSocket, 'message:new');
    const aliceSocket = createClient(baseUrl, {
      auth: { token: alice.token },
      transports: ['websocket'],
      reconnection: false,
    });
    openSockets.push(aliceSocket);

    const immediateAck = await new Promise((resolve, reject) => {
      aliceSocket.once('connect', () => {
        aliceSocket.emit(
          'message:send',
          {
            conversationId: convId,
            clientId: 'immediate-on-connect',
            content: 'Instant message',
          },
          resolve,
        );
      });
      aliceSocket.once('connect_error', reject);
    });

    assert.equal(immediateAck.ok, true);
    assert.equal(immediateAck.data.message.content, 'Instant message');
    const receivedByBob = await bobMsgPromise;
    assert.equal(receivedByBob.message.id, immediateAck.data.message.id);

    // Wait for slow online broadcast, then verify fast disconnect never leaves stale online
    await new Promise((r) => setTimeout(r, 150));
    aliceSocket.disconnect();
    await new Promise((r) => setTimeout(r, 160));
    bobPresenceEvents.length = 0;

    // 2. Fast connect -> disconnect before slow getPartnerIds resolves
    const fastSocket = createClient(baseUrl, {
      auth: { token: alice.token },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise((resolve, reject) => {
      fastSocket.once('connect', () => {
        fastSocket.disconnect();
        resolve();
      });
      fastSocket.once('connect_error', reject);
    });

    await new Promise((r) => setTimeout(r, 300));
    // Must not end with a stale isOnline: true after disconnect
    const lastEvent = bobPresenceEvents[bobPresenceEvents.length - 1];
    if (lastEvent) {
      assert.equal(lastEvent.isOnline, false);
    }
    assert.equal(
      bobPresenceEvents.some((e) => e.isOnline === true),
      false,
    );
  });

  it('paginates conversations consistently without skipping lastMessageAt = null or tied timestamps', async () => {
    const alice = await signupUser('Alice', 'alice_01', 'alice@example.com');
    const bob = await signupUser('Bob', 'bob_02', 'bob@example.com');
    const carol = await signupUser('Carol', 'carol_03', 'carol@example.com');
    const dave = await signupUser('Dave', 'dave_04', 'dave@example.com');
    const erin = await signupUser('Erin', 'erin_05', 'erin@example.com');

    async function createConv(participantId) {
      const res = await fetch(`${baseUrl}/api/v1/conversations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${alice.token}`,
        },
        body: JSON.stringify({ participantId }),
      });
      return (await res.json()).data.conversation.id;
    }

    const c1 = await createConv(bob.user.id);
    const c2 = await createConv(carol.user.id);
    const c3 = await createConv(dave.user.id);
    const c4 = await createConv(erin.user.id);

    // c1 & c2 share identical lastMessageAt (tie), while c3 & c4 have lastMessageAt = null
    // with newer updatedAt than c1/c2 (which previously caused c3/c4 to be skipped).
    const tMessaged = new Date('2026-12-25T10:00:00.000Z');
    store.ConversationModel._setTimestamps(c1, {
      lastMessageAt: tMessaged,
      updatedAt: tMessaged,
    });
    store.ConversationModel._setTimestamps(c2, {
      lastMessageAt: tMessaged,
      updatedAt: tMessaged,
    });
    store.ConversationModel._setTimestamps(c3, {
      lastMessageAt: null,
      updatedAt: new Date('2026-12-25T12:00:00.000Z'),
    });
    store.ConversationModel._setTimestamps(c4, {
      lastMessageAt: null,
      updatedAt: new Date('2026-12-25T11:00:00.000Z'),
    });

    const collectedIds = [];
    let cursor = null;
    let pages = 0;

    do {
      const url = cursor
        ? `${baseUrl}/api/v1/conversations?limit=1&before=${encodeURIComponent(cursor)}`
        : `${baseUrl}/api/v1/conversations?limit=1`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.data.conversations.length, 1);
      collectedIds.push(body.data.conversations[0].id);
      cursor = body.data.nextCursor;
      pages += 1;
      if (!body.data.hasMore) {
        assert.equal(cursor, null);
      }
    } while (cursor);

    assert.equal(pages, 4);
    assert.equal(new Set(collectedIds).size, 4);
    assert.deepEqual(new Set(collectedIds), new Set([c1, c2, c3, c4]));
    // Messaged conversations appear before null-lastMessageAt ones; c3 (12:00) before c4 (11:00)
    assert.equal(collectedIds[2], c3);
    assert.equal(collectedIds[3], c4);

    // Invalid cursor must return 400 VALIDATION_ERROR
    const badCursorRes = await fetch(
      `${baseUrl}/api/v1/conversations?before=not-a-valid-cursor`,
      { headers: { Authorization: `Bearer ${alice.token}` } },
    );
    assert.equal(badCursorRes.status, 400);
    assert.equal((await badCursorRes.json()).error.code, 'VALIDATION_ERROR');
  });
});
