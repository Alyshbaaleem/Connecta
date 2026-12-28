// Per-user IndexedDB offline message queue (no service worker).
// Stores outgoing messages separated by userId with autoIncrement seq for strict ordering.

const DB_NAME = 'connecta_offline_v1';
const DB_VERSION = 1;
const OUTBOX_STORE = 'outbox';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }

    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, {
          keyPath: 'seq',
          autoIncrement: true,
        });
        store.createIndex('by_user_seq', ['userId', 'seq'], { unique: false });
        store.createIndex('by_user_client', ['userId', 'clientId'], { unique: true });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open IndexedDB.'));
    };
  });

  return dbPromise;
}

function runTransaction(mode, work) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(OUTBOX_STORE, mode);
        const store = tx.objectStore(OUTBOX_STORE);
        let result;

        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));

        work(store, (val) => {
          result = val;
        });
      }),
  );
}

/**
 * Enqueue a new outgoing message for userId.
 * Returns the persisted outbox record including its IndexedDB-assigned seq.
 */
export async function enqueueOutboxMessage({
  userId,
  conversationId,
  clientId,
  content,
  createdAt = new Date().toISOString(),
}) {
  const record = {
    userId,
    conversationId,
    clientId,
    content,
    status: 'pending',
    errorMessage: null,
    attempts: 0,
    nextRetryAt: 0,
    createdAt,
  };

  return runTransaction('readwrite', (store, setResult) => {
    const req = store.add(record);
    req.onsuccess = () => {
      setResult({ ...record, seq: req.result });
    };
  });
}

/**
 * List all outbox records (pending and failed) for userId in strict seq order.
 */
export async function getOutboxForUser(userId) {
  if (!userId) return [];
  return runTransaction('readonly', (store, setResult) => {
    const index = store.index('by_user_seq');
    const range = IDBKeyRange.bound([userId, 0], [userId, Number.MAX_SAFE_INTEGER]);
    const req = index.getAll(range);
    req.onsuccess = () => setResult(req.result || []);
  });
}

/**
 * List outbox records for a specific conversation owned by userId in strict seq order.
 */
export async function getOutboxForConversation(userId, conversationId) {
  const all = await getOutboxForUser(userId);
  return all.filter((item) => item.conversationId === conversationId);
}

/**
 * Return the earliest pending item for userId, skipping failed items so they never block the queue.
 */
export async function getNextPendingOutboxItem(userId) {
  if (!userId) return null;
  return runTransaction('readonly', (store, setResult) => {
    const index = store.index('by_user_seq');
    const range = IDBKeyRange.bound([userId, 0], [userId, Number.MAX_SAFE_INTEGER]);
    let found = null;
    const cursorReq = index.openCursor(range);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        setResult(found);
        return;
      }
      const value = cursor.value;
      if (value.status === 'pending') {
        found = value;
        setResult(found);
        return;
      }
      cursor.continue();
    };
  });
}

/**
 * Update an outbox record only if it still exists and belongs to userId.
 */
export async function updateOutboxItem(seq, userId, patch) {
  if (typeof seq !== 'number' || !userId) return null;
  return runTransaction('readwrite', (store, setResult) => {
    const getReq = store.get(seq);
    getReq.onsuccess = () => {
      const current = getReq.result;
      if (!current || current.userId !== userId) {
        setResult(null);
        return;
      }
      const updated = { ...current, ...patch };
      const putReq = store.put(updated);
      putReq.onsuccess = () => setResult(updated);
    };
  });
}

/**
 * Mark an outbox item as permanently failed so it does not block subsequent pending items.
 */
export async function markOutboxItemFailed(seq, userId, errorMessage) {
  return updateOutboxItem(seq, userId, {
    status: 'failed',
    errorMessage: errorMessage || 'Failed to send message',
  });
}

/**
 * Move a failed outbox item back to pending so the user can retry sending with the same clientId.
 */
export async function requeueOutboxItem(seq, userId) {
  return updateOutboxItem(seq, userId, {
    status: 'pending',
    errorMessage: null,
    attempts: 0,
    nextRetryAt: 0,
  });
}

/**
 * Remove an outbox item by seq ONLY after server acknowledgement (or explicit user dismissal).
 */
export async function deleteOutboxItem(seq, userId) {
  if (typeof seq !== 'number' || !userId) return false;
  return runTransaction('readwrite', (store, setResult) => {
    const getReq = store.get(seq);
    getReq.onsuccess = () => {
      const current = getReq.result;
      if (!current || current.userId !== userId) {
        setResult(false);
        return;
      }
      const delReq = store.delete(seq);
      delReq.onsuccess = () => setResult(true);
    };
  });
}

/**
 * Remove an outbox item by (userId, clientId), e.g. when dismissing a failed entry.
 */
export async function deleteOutboxItemByClientId(userId, clientId) {
  if (!userId || !clientId) return false;
  return runTransaction('readwrite', (store, setResult) => {
    const index = store.index('by_user_client');
    const getReq = index.getKey([userId, clientId]);
    getReq.onsuccess = () => {
      const seq = getReq.result;
      if (typeof seq !== 'number') {
        setResult(false);
        return;
      }
      const delReq = store.delete(seq);
      delReq.onsuccess = () => setResult(true);
    };
  });
}
