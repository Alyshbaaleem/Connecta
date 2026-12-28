// Connecta API client with in-memory access token, cross-tab locked refresh,
// and BroadcastChannel session synchronization.

const API_BASE = '/api/v1';
const REFRESH_LOCK_NAME = 'connecta_auth_refresh';
const AUTH_CHANNEL_NAME = 'connecta_auth';
const REFRESH_LEAD_MS = 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

let accessToken = null;
let currentUser = null;
let refreshInFlight = null;
let proactiveRefreshTimer = null;

const sessionEndedListeners = new Set();
const sessionChangedListeners = new Set();
const authChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(AUTH_CHANNEL_NAME) : null;

if (authChannel) {
  authChannel.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;

    if (data.type === 'LOGOUT') {
      clearSessionState();
      notifySessionEnded('logged_out');
      return;
    }

    if (data.type === 'LOGIN') {
      notifySessionChanged({
        type: 'LOGIN',
        userId: typeof data.userId === 'string' ? data.userId : null,
      });
    }
  });
}

export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Array<{ field?: string, message: string }>} [details]
   */
  constructor(status, code, message, details = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function notifySessionEnded(reason) {
  for (const listener of sessionEndedListeners) {
    try {
      listener(reason);
    } catch {
      // Keep notifying remaining listeners.
    }
  }
}

function notifySessionChanged(event) {
  for (const listener of sessionChangedListeners) {
    try {
      listener(event);
    } catch {
      // Keep notifying remaining listeners.
    }
  }
}

function clearProactiveRefresh() {
  if (proactiveRefreshTimer !== null) {
    clearTimeout(proactiveRefreshTimer);
    proactiveRefreshTimer = null;
  }
}

export function decodeJwtPayload(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

export function getTokenUserId(token = accessToken) {
  if (!token) return null;
  const payload = decodeJwtPayload(token);
  return typeof payload?.sub === 'string' ? payload.sub : null;
}

export function isAccessTokenExpiringSoon(bufferMs = 15_000, token = accessToken) {
  if (!token) return true;
  const payload = decodeJwtPayload(token);
  if (typeof payload?.exp !== 'number') return true;
  return payload.exp * 1000 - Date.now() <= bufferMs;
}

function scheduleProactiveRefresh(token) {
  clearProactiveRefresh();
  const payload = decodeJwtPayload(token);
  const expMs = typeof payload?.exp === 'number' ? payload.exp * 1000 : null;
  if (!expMs) return;

  const remainingMs = expMs - Date.now();
  if (remainingMs <= 0) return;

  const delayMs =
    remainingMs > REFRESH_LEAD_MS + 5_000
      ? remainingMs - REFRESH_LEAD_MS
      : Math.max(1_000, Math.floor(remainingMs / 2));

  proactiveRefreshTimer = setTimeout(() => {
    refreshAccessToken().catch((err) => {
      if (err instanceof ApiError && err.status === 401) {
        notifySessionEnded('expired');
      }
    });
  }, Math.min(delayMs, MAX_TIMEOUT_MS));
}

function clearSessionState() {
  accessToken = null;
  currentUser = null;
  clearProactiveRefresh();
}

function assertTokenMatchesCurrentUser(token) {
  const tokenUserId = getTokenUserId(token);
  if (currentUser?.id && tokenUserId && tokenUserId !== currentUser.id) {
    clearSessionState();
    notifySessionChanged({ type: 'USER_CHANGED', userId: tokenUserId });
    throw new ApiError(401, 'UNAUTHORIZED', 'Active account changed in another tab.');
  }
}

function setSessionState(token, user) {
  if (user !== undefined) {
    currentUser = user;
  } else {
    assertTokenMatchesCurrentUser(token);
  }
  accessToken = token;
  scheduleProactiveRefresh(token);
}

async function runWithRefreshLock(task) {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(REFRESH_LOCK_NAME, task);
  }
  return task();
}

async function parseJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function performRefreshRequest() {
  const res = await fetch(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    credentials: 'same-origin',
  });
  const payload = await parseJsonSafe(res);

  if (!res.ok || !payload?.ok || !payload?.data?.accessToken) {
    const code = payload?.error?.code ?? 'UNAUTHORIZED';
    const message = payload?.error?.message ?? 'Session expired. Please sign in again.';
    if (res.status === 401) {
      clearSessionState();
    }
    throw new ApiError(res.status, code, message, payload?.error?.details ?? []);
  }

  setSessionState(payload.data.accessToken);
  return payload.data.accessToken;
}

/**
 * Subscribe to unexpected session termination (expired refresh or logout in another tab).
 * @param {(reason: 'expired' | 'logged_out') => void} listener
 * @returns {() => void}
 */
export function onSessionEnded(listener) {
  sessionEndedListeners.add(listener);
  return () => sessionEndedListeners.delete(listener);
}

/**
 * Subscribe to cross-tab login or identity changes.
 * @param {(event: { type: 'LOGIN' | 'USER_CHANGED', userId: string | null }) => void} listener
 * @returns {() => void}
 */
export function onSessionChanged(listener) {
  sessionChangedListeners.add(listener);
  return () => sessionChangedListeners.delete(listener);
}

export function getAccessToken() {
  return accessToken;
}

export function getCurrentUser() {
  return currentUser;
}

/**
 * Refresh the in-memory access token.
 * Serialized both within the current tab (shared promise) and across tabs (navigator.locks)
 * so the rotating refresh token cookie is never replayed concurrently.
 */
export async function refreshAccessToken() {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = runWithRefreshLock(performRefreshRequest).finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

/**
 * Perform an authenticated or public REST call against /api/v1.
 * Automatically acquires or refreshes the in-memory access token on 401.
 * Refuses to send authenticated requests if the in-memory token belongs to another user.
 */
export async function apiFetch(path, options = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    auth = true,
    signal,
    _retried = false,
  } = options;

  let tokenUsed = null;
  if (auth) {
    if (!accessToken) {
      await refreshAccessToken();
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    assertTokenMatchesCurrentUser(accessToken);
    tokenUsed = accessToken;
  }

  const requestHeaders = { ...headers };
  if (auth && tokenUsed) {
    requestHeaders.Authorization = `Bearer ${tokenUsed}`;
  }

  let serializedBody;
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(body);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: requestHeaders,
    body: serializedBody,
    credentials: 'same-origin',
    signal,
  });

  if (res.status === 401 && auth && !_retried) {
    // Reuse token if another concurrent call already rotated it, otherwise refresh under lock.
    if (!accessToken || accessToken === tokenUsed) {
      try {
        await refreshAccessToken();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          notifySessionEnded('expired');
        }
        throw err;
      }
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    assertTokenMatchesCurrentUser(accessToken);
    return apiFetch(path, { ...options, _retried: true });
  }

  const payload = await parseJsonSafe(res);
  if (!res.ok || !payload?.ok) {
    const code = payload?.error?.code ?? 'INTERNAL_ERROR';
    const message = payload?.error?.message ?? 'Request failed. Please try again.';
    const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
    if (res.status === 401 && auth) {
      clearSessionState();
      notifySessionEnded('expired');
    }
    throw new ApiError(res.status, code, message, details);
  }

  return payload.data;
}

export async function signup({ name, username, email, password }) {
  const data = await apiFetch('/auth/signup', {
    method: 'POST',
    auth: false,
    body: { name, username, email, password },
  });
  setSessionState(data.accessToken, data.user);
  authChannel?.postMessage({ type: 'LOGIN', userId: data.user.id });
  return data;
}

export async function login({ identifier, password }) {
  const data = await apiFetch('/auth/login', {
    method: 'POST',
    auth: false,
    body: { identifier, password },
  });
  setSessionState(data.accessToken, data.user);
  authChannel?.postMessage({ type: 'LOGIN', userId: data.user.id });
  return data;
}

export async function fetchCurrentUser() {
  const data = await apiFetch('/auth/me', {
    method: 'GET',
    auth: true,
  });
  if (currentUser?.id && data.user?.id && currentUser.id !== data.user.id) {
    clearSessionState();
    notifySessionChanged({ type: 'USER_CHANGED', userId: data.user.id });
    throw new ApiError(401, 'UNAUTHORIZED', 'Active account changed in another tab.');
  }
  currentUser = data.user;
  return data.user;
}

export async function restoreSession() {
  await refreshAccessToken();
  return fetchCurrentUser();
}

export async function logout() {
  try {
    await runWithRefreshLock(async () => {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      });
    });
  } finally {
    clearSessionState();
    authChannel?.postMessage({ type: 'LOGOUT' });
  }
}

export async function searchUsers(query, { limit = 10, signal } = {}) {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
  });
  return apiFetch(`/users/search?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function listConversations({ before, limit = 20, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (before) {
    params.set('before', before);
  }
  return apiFetch(`/conversations?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function findOrCreateConversation(participantId) {
  return apiFetch('/conversations', {
    method: 'POST',
    body: { participantId },
  });
}

export async function getConversation(conversationId, { signal } = {}) {
  return apiFetch(`/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'GET',
    signal,
  });
}

export async function listMessages(conversationId, { before, after, limit = 30, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (before) {
    params.set('before', before);
  } else if (after) {
    params.set('after', after);
  }
  return apiFetch(`/conversations/${encodeURIComponent(conversationId)}/messages?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}
