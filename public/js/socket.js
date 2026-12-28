// Socket.IO client manager bound to a single authenticated user identity.
import {
  ApiError,
  getAccessToken,
  getTokenUserId,
  isAccessTokenExpiringSoon,
  refreshAccessToken,
} from './api.js';

let activeSocket = null;
let boundUserId = null;
let hasConnectedOnce = false;
let authRetryCount = 0;
let refreshingSocketAuth = false;

export function disconnectSocket() {
  if (activeSocket) {
    activeSocket.removeAllListeners();
    activeSocket.io?.removeAllListeners();
    activeSocket.disconnect();
    activeSocket = null;
  }
  boundUserId = null;
  hasConnectedOnce = false;
  authRetryCount = 0;
  refreshingSocketAuth = false;
}

export function isSocketConnected() {
  return Boolean(activeSocket?.connected);
}

export function nudgeSocketReconnect() {
  if (activeSocket && !activeSocket.connected) {
    activeSocket.connect();
  }
}

/**
 * Connect Socket.IO for expectedUserId.
 * Proactively refreshes expired/expiring access tokens before reconnecting
 * and refuses to connect or emit if the token identity ever diverges.
 */
export function connectSocket({
  expectedUserId,
  onConnectionState,
  onConnect,
  onMessageNew,
  onMessageStatus,
  onTypingUpdate,
  onPresenceUpdate,
  onIdentityMismatch,
  onAuthError,
}) {
  disconnectSocket();

  if (typeof window.io !== 'function') {
    onConnectionState?.('disconnected');
    return null;
  }

  boundUserId = expectedUserId;
  hasConnectedOnce = false;
  authRetryCount = 0;

  onConnectionState?.('connecting');

  const socket = window.io({
    auth: async (cb) => {
      try {
        let token = getAccessToken();
        if (!token || isAccessTokenExpiringSoon(10_000, token)) {
          token = await refreshAccessToken();
        }
        const tokenUserId = getTokenUserId(token);
        if (tokenUserId && boundUserId && tokenUserId !== boundUserId) {
          cb({ token: '' });
          queueMicrotask(() => {
            disconnectSocket();
            onIdentityMismatch?.(tokenUserId);
          });
          return;
        }
        cb({ token: token || '' });
      } catch (err) {
        cb({ token: '' });
        if (err instanceof ApiError && err.status === 401) {
          queueMicrotask(() => {
            disconnectSocket();
            onAuthError?.(err);
          });
        }
      }
    },
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });

  activeSocket = socket;

  socket.on('connect', () => {
    if (activeSocket !== socket) return;
    const tokenUserId = getTokenUserId();
    if (!tokenUserId || tokenUserId !== boundUserId) {
      disconnectSocket();
      onIdentityMismatch?.(tokenUserId);
      return;
    }

    const isReconnect = hasConnectedOnce;
    hasConnectedOnce = true;
    authRetryCount = 0;
    onConnectionState?.('connected');
    onConnect?.({ isReconnect });
  });

  socket.on('disconnect', (reason) => {
    if (activeSocket !== socket) return;
    onConnectionState?.(reason === 'io client disconnect' ? 'disconnected' : 'reconnecting');
  });

  socket.io.on('reconnect_attempt', () => {
    if (activeSocket !== socket) return;
    onConnectionState?.('reconnecting');
  });

  socket.on('connect_error', async (err) => {
    if (activeSocket !== socket) return;

    const isAuthError =
      err?.message === 'UNAUTHORIZED' || err?.data?.code === 'UNAUTHORIZED';

    if (!isAuthError) {
      onConnectionState?.('reconnecting');
      return;
    }

    if (refreshingSocketAuth) return;
    if (authRetryCount >= 2) {
      onConnectionState?.('disconnected');
      onAuthError?.(err);
      return;
    }

    authRetryCount += 1;
    refreshingSocketAuth = true;
    onConnectionState?.('reconnecting');

    try {
      const nextToken = await refreshAccessToken();
      if (activeSocket !== socket) return;
      const nextUserId = getTokenUserId(nextToken);
      if (nextUserId && nextUserId !== boundUserId) {
        disconnectSocket();
        onIdentityMismatch?.(nextUserId);
        return;
      }
      socket.connect();
    } catch (refreshErr) {
      if (activeSocket !== socket) return;
      if (refreshErr instanceof ApiError && refreshErr.status === 401) {
        onConnectionState?.('disconnected');
        onAuthError?.(refreshErr);
      }
    } finally {
      refreshingSocketAuth = false;
    }
  });

  socket.on('message:new', (payload) => {
    if (activeSocket !== socket) return;
    onMessageNew?.(payload);
  });

  socket.on('message:status', (payload) => {
    if (activeSocket !== socket) return;
    onMessageStatus?.(payload);
  });

  socket.on('typing:update', (payload) => {
    if (activeSocket !== socket) return;
    onTypingUpdate?.(payload);
  });

  socket.on('presence:update', (payload) => {
    if (activeSocket !== socket) return;
    onPresenceUpdate?.(payload);
  });

  return socket;
}

/**
 * Emit a Client -> Server Socket.IO event with acknowledgement timeout and identity check.
 * @param {string} eventName
 * @param {Record<string, unknown>} payload
 * @param {number} [timeoutMs]
 * @returns {Promise<{ ok: boolean, data?: any, error?: { code: string, message: string } }>}
 */
export function emitWithAck(eventName, payload, timeoutMs = 10_000) {
  const socket = activeSocket;
  if (!socket || !socket.connected) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'DISCONNECTED',
        message: 'Not connected to real-time server',
      },
    });
  }

  const tokenUserId = getTokenUserId();
  if (!tokenUserId || tokenUserId !== boundUserId) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'IDENTITY_MISMATCH',
        message: 'Active account changed',
      },
    });
  }

  return new Promise((resolve) => {
    socket.timeout(timeoutMs).emit(eventName, payload, (err, response) => {
      if (err) {
        resolve({
          ok: false,
          error: {
            code: 'TIMEOUT',
            message: 'Message acknowledgement timed out',
          },
        });
        return;
      }
      if (!response || typeof response !== 'object') {
        resolve({
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Invalid server acknowledgement',
          },
        });
        return;
      }
      resolve(response);
    });
  });
}
