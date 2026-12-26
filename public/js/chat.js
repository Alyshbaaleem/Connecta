import {
  ApiError,
  fetchCurrentUser,
  findOrCreateConversation,
  getConversation,
  getTokenUserId,
  listConversations,
  listMessages,
  logout,
  onSessionChanged,
  onSessionEnded,
  refreshAccessToken,
  restoreSession,
  searchUsers,
} from './api.js';
import {
  formatDateTime,
  formatPresence,
  getInitial,
  renderConversationList,
  renderMessageList,
  renderSearchResults,
} from './chat-render.js';
import { connectSocket, disconnectSocket, emitWithAck, isSocketConnected } from './socket.js';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const SEARCH_DEBOUNCE_MS = 250;
const CONVERSATIONS_PAGE_SIZE = 20;
const MESSAGES_PAGE_SIZE = 30;
const MAX_MESSAGE_LENGTH = 4000;
const TYPING_STOP_DELAY_MS = 2500;
const TYPING_KEEPALIVE_MS = 2000;
const TYPING_REMOTE_EXPIRE_MS = 5000;
const STATUS_RANK = {
  failed: 0,
  queued: 0,
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

const els = {
  chatLoading: document.getElementById('chat-loading'),
  loadingMessage: document.getElementById('loading-message'),
  loadingActions: document.getElementById('loading-actions'),
  retrySessionBtn: document.getElementById('retry-session-btn'),
  chatApp: document.getElementById('chat-app'),

  sidebarToggle: document.getElementById('sidebar-toggle'),
  sidebarClose: document.getElementById('sidebar-close'),
  sidebarBackdrop: document.getElementById('sidebar-backdrop'),
  mobileOpenDrawerBtn: document.getElementById('mobile-open-drawer-btn'),

  userSearchInput: document.getElementById('user-search-input'),
  userSearchClear: document.getElementById('user-search-clear'),
  userSearchHint: document.getElementById('user-search-hint'),
  userSearchPanel: document.getElementById('user-search-panel'),
  userSearchClose: document.getElementById('user-search-close'),
  searchLoading: document.getElementById('search-loading'),
  searchError: document.getElementById('search-error'),
  searchErrorText: document.getElementById('search-error-text'),
  retrySearchBtn: document.getElementById('retry-search-btn'),
  searchEmpty: document.getElementById('search-empty'),
  searchEmptyText: document.getElementById('search-empty-text'),
  userSearchResults: document.getElementById('user-search-results'),

  refreshConversationsBtn: document.getElementById('refresh-conversations-btn'),
  conversationsLoading: document.getElementById('conversations-loading'),
  conversationsError: document.getElementById('conversations-error'),
  conversationsErrorText: document.getElementById('conversations-error-text'),
  retryConversationsBtn: document.getElementById('retry-conversations-btn'),
  conversationsEmpty: document.getElementById('conversations-empty'),
  conversationList: document.getElementById('conversation-list'),
  conversationsMoreWrap: document.getElementById('conversations-more-wrap'),
  conversationsMoreError: document.getElementById('conversations-more-error'),
  conversationsMoreErrorText: document.getElementById('conversations-more-error-text'),
  loadMoreConversationsBtn: document.getElementById('load-more-conversations-btn'),

  userAvatar: document.getElementById('user-avatar'),
  userName: document.getElementById('user-name'),
  userHandle: document.getElementById('user-handle'),
  welcomeName: document.getElementById('welcome-name'),
  detailName: document.getElementById('detail-name'),
  detailUsername: document.getElementById('detail-username'),
  detailEmail: document.getElementById('detail-email'),
  detailJoined: document.getElementById('detail-joined'),
  sessionStatusAlert: document.getElementById('session-status-alert'),
  refreshSessionBtn: document.getElementById('refresh-session-btn'),

  workspaceTitle: document.getElementById('workspace-title'),
  activePeer: document.getElementById('active-peer'),
  activePeerAvatar: document.getElementById('active-peer-avatar'),
  activePeerDot: document.getElementById('active-peer-dot'),
  activePeerName: document.getElementById('active-peer-name'),
  activePeerStatus: document.getElementById('active-peer-status'),
  connectionPill: document.getElementById('connection-pill'),

  chatEmptyStage: document.getElementById('chat-empty-stage'),
  chatThread: document.getElementById('chat-thread'),
  messagesViewport: document.getElementById('messages-viewport'),
  messagesPagination: document.getElementById('messages-pagination'),
  loadOlderMessagesBtn: document.getElementById('load-older-messages-btn'),
  messagesOlderError: document.getElementById('messages-older-error'),
  messagesOlderErrorText: document.getElementById('messages-older-error-text'),
  retryOlderMessagesBtn: document.getElementById('retry-older-messages-btn'),
  messagesStartMarker: document.getElementById('messages-start-marker'),
  messagesStateWrap: document.getElementById('messages-state-wrap'),
  messagesLoading: document.getElementById('messages-loading'),
  messagesError: document.getElementById('messages-error'),
  messagesErrorText: document.getElementById('messages-error-text'),
  retryMessagesBtn: document.getElementById('retry-messages-btn'),
  messagesEmpty: document.getElementById('messages-empty'),
  messageList: document.getElementById('message-list'),

  typingIndicator: document.getElementById('typing-indicator'),
  typingIndicatorText: document.getElementById('typing-indicator-text'),
  composerNotice: document.getElementById('composer-notice'),
  messageForm: document.getElementById('message-form'),
  messageInput: document.getElementById('message-input'),
  messageSendBtn: document.getElementById('message-send-btn'),

  logoutButtons: [
    document.getElementById('sidebar-logout-btn'),
    document.getElementById('topbar-logout-btn'),
  ],
};

const state = {
  currentUser: null,

  searchQuery: '',
  searchResults: [],
  openingUserId: null,
  searchTimerId: null,
  searchController: null,

  conversations: [],
  conversationsNextCursor: null,
  conversationsHasMore: false,
  conversationsController: null,

  activeConversationId: null,
  messages: [],
  messagesNextCursor: null,
  messagesHasMore: false,
  messagesController: null,
  loadingOlderMessages: false,

  sendQueue: [],
  drainingQueue: false,
  queueRetryTimerId: null,

  lastSyncedMessageId: null,
  typingConversationTimers: new Map(),
  outgoingTypingConvId: null,
  outgoingTypingStopTimer: null,
  lastTypingSentAt: 0,
};

function isAbortError(err) {
  return err instanceof DOMException && err.name === 'AbortError';
}

function generateClientId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
}

function resetLocalSessionArtifacts() {
  clearTimeout(state.searchTimerId);
  clearTimeout(state.queueRetryTimerId);
  clearTimeout(state.outgoingTypingStopTimer);
  for (const timerId of state.typingConversationTimers.values()) {
    clearTimeout(timerId);
  }
  state.typingConversationTimers.clear();
  state.searchController?.abort();
  state.conversationsController?.abort();
  state.messagesController?.abort();
  state.sendQueue = [];
  state.drainingQueue = false;
  state.outgoingTypingConvId = null;
  disconnectSocket();
}

function redirectToLogin(reason) {
  resetLocalSessionArtifacts();
  const suffix = reason ? `?reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/login.html${suffix}`);
}

function reloadTabForChangedAccount() {
  resetLocalSessionArtifacts();
  window.location.replace('/chat.html');
}

function setSidebarOpen(open) {
  els.chatApp.classList.toggle('sidebar-open', open);
  els.sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function updateConnectionPill(status) {
  const labels = {
    connected: 'Live',
    connecting: 'Connecting...',
    reconnecting: 'Reconnecting...',
    disconnected: 'Offline',
  };
  els.connectionPill.textContent = labels[status] || 'Offline';
  els.connectionPill.className = `session-pill is-${status}`;
}

function renderCurrentUser(user) {
  const displayName = user.name || user.username || 'User';
  els.userAvatar.textContent = getInitial(displayName);
  els.userName.textContent = displayName;
  els.userHandle.textContent = `@${user.username}`;
  els.welcomeName.textContent = displayName;
  els.detailName.textContent = displayName;
  els.detailUsername.textContent = `@${user.username}`;
  els.detailEmail.textContent = user.email || '—';
  els.detailJoined.textContent = formatDateTime(user.createdAt);
}

function showSessionStatus(text, isError = false) {
  els.sessionStatusAlert.className = `alert ${isError ? 'alert-error' : 'alert-success'}`;
  els.sessionStatusAlert.textContent = text;
  els.sessionStatusAlert.hidden = false;
}

function showComposerNotice(text) {
  if (!text) {
    els.composerNotice.textContent = '';
    els.composerNotice.hidden = true;
    return;
  }
  els.composerNotice.textContent = text;
  els.composerNotice.hidden = false;
}

function updateLastKnownMessageId(messageId) {
  if (!messageId || !OBJECT_ID_PATTERN.test(messageId)) return;
  if (!state.lastSyncedMessageId || messageId > state.lastSyncedMessageId) {
    state.lastSyncedMessageId = messageId;
  }
}

function sortConversationsByRecency() {
  state.conversations.sort((a, b) => {
    const aHasMsg = Boolean(a.lastMessage);
    const bHasMsg = Boolean(b.lastMessage);
    if (aHasMsg !== bHasMsg) return aHasMsg ? -1 : 1;
    const aTime = Date.parse(a.lastMessage?.createdAt || a.updatedAt || 0) || 0;
    const bTime = Date.parse(b.lastMessage?.createdAt || b.updatedAt || 0) || 0;
    return bTime - aTime;
  });
}

function syncConversationsListUI() {
  renderConversationList(els.conversationList, state.conversations, {
    activeConversationId: state.activeConversationId,
    currentUserId: state.currentUser.id,
    typingConversationIds: state.typingConversationTimers,
    onSelect: (conv) => {
      void selectConversation(conv);
    },
  });

  const hasItems = state.conversations.length > 0;
  els.conversationsEmpty.hidden = hasItems;
  els.conversationsMoreWrap.hidden = !state.conversationsHasMore;
}

function getActiveConversation() {
  if (!state.activeConversationId) return null;
  return state.conversations.find((c) => c.id === state.activeConversationId) || null;
}

function renderActiveHeader(conversation) {
  if (!conversation) return;
  const peer = conversation.participant || {
    name: 'Unknown User',
    username: 'unknown',
    isOnline: false,
    lastSeen: null,
  };
  const displayName = peer.name || peer.username;
  const isTyping = state.typingConversationTimers.has(conversation.id);

  els.workspaceTitle.hidden = true;
  els.activePeer.hidden = false;
  els.activePeerAvatar.textContent = getInitial(displayName);
  els.activePeerDot.className = peer.isOnline ? 'online-dot is-online' : 'online-dot';
  els.activePeerName.textContent = `${displayName} (@${peer.username})`;

  if (isTyping) {
    els.activePeerStatus.textContent = 'Typing...';
    els.activePeerStatus.className = 'active-peer-status is-typing';
    els.typingIndicatorText.textContent = `${displayName} is typing...`;
    els.typingIndicator.hidden = false;
  } else {
    els.activePeerStatus.textContent = formatPresence(peer);
    els.activePeerStatus.className = 'active-peer-status';
    els.typingIndicatorText.textContent = '';
    els.typingIndicator.hidden = true;
  }
}

function renderActiveMessages() {
  renderMessageList(els.messageList, state.messages, state.currentUser.id, {
    onRetryFailed: (msg) => retryFailedMessage(msg),
    onDismissFailed: (msg) => dismissFailedMessage(msg),
  });

  const hasMessages = state.messages.length > 0;
  els.messagesStateWrap.hidden = hasMessages;
  els.messagesEmpty.hidden = hasMessages;
  syncMessagesPaginationUI();
}

function isNearBottom() {
  const el = els.messagesViewport;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 96;
}

function scrollToBottom() {
  els.messagesViewport.scrollTop = els.messagesViewport.scrollHeight;
}

function higherStatus(a, b) {
  return (STATUS_RANK[a] ?? 0) >= (STATUS_RANK[b] ?? 0) ? a : b;
}

function mergeServerMessageIntoActive(serverMsg) {
  updateLastKnownMessageId(serverMsg.id);
  if (serverMsg.conversationId !== state.activeConversationId) return false;

  const idx = state.messages.findIndex(
    (m) =>
      (m.id && m.id === serverMsg.id) ||
      (m.clientId && serverMsg.clientId && m.clientId === serverMsg.clientId),
  );

  if (idx !== -1) {
    const existing = state.messages[idx];
    state.messages[idx] = {
      ...serverMsg,
      status: higherStatus(existing.status, serverMsg.status),
    };
  } else {
    // Keep optimistic queued/sending/failed messages at the end in chronological order.
    const firstPendingIdx = state.messages.findIndex(
      (m) => !OBJECT_ID_PATTERN.test(m.id || ''),
    );
    if (firstPendingIdx === -1) {
      state.messages.push(serverMsg);
    } else {
      state.messages.splice(firstPendingIdx, 0, serverMsg);
    }
  }

  return true;
}

async function loadInitialConversations() {
  state.conversationsController?.abort();
  const controller = new AbortController();
  state.conversationsController = controller;

  els.conversationsLoading.hidden = false;
  els.conversationsError.hidden = true;
  els.conversationsEmpty.hidden = true;
  els.conversationsMoreWrap.hidden = true;
  els.conversationsMoreError.hidden = true;
  els.conversationList.replaceChildren();
  els.refreshConversationsBtn.disabled = true;

  try {
    const data = await listConversations({
      limit: CONVERSATIONS_PAGE_SIZE,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;

    state.conversations = data.conversations;
    state.conversationsNextCursor = data.nextCursor;
    state.conversationsHasMore = data.hasMore;
    for (const conv of data.conversations) {
      updateLastKnownMessageId(conv.lastMessage?.id);
    }
    els.conversationsLoading.hidden = true;
    syncConversationsListUI();
  } catch (err) {
    if (isAbortError(err)) return;
    els.conversationsLoading.hidden = true;
    els.conversationsErrorText.textContent =
      err instanceof ApiError ? err.message : 'Unable to load conversations.';
    els.conversationsError.hidden = false;
  } finally {
    if (state.conversationsController === controller) {
      els.refreshConversationsBtn.disabled = false;
    }
  }
}

async function refreshConversationsSilently() {
  try {
    const data = await listConversations({ limit: CONVERSATIONS_PAGE_SIZE });
    const existingExtra = state.conversations.filter(
      (oldConv) => !data.conversations.some((fresh) => fresh.id === oldConv.id),
    );
    state.conversations = [...data.conversations, ...existingExtra];
    if (!state.conversationsNextCursor) {
      state.conversationsNextCursor = data.nextCursor;
      state.conversationsHasMore = data.hasMore;
    }
    for (const conv of data.conversations) {
      updateLastKnownMessageId(conv.lastMessage?.id);
    }
    sortConversationsByRecency();
    syncConversationsListUI();
    const active = getActiveConversation();
    if (active) renderActiveHeader(active);
  } catch {
    // Keep existing list on transient reconnect refresh errors.
  }
}

async function loadMoreConversations() {
  if (!state.conversationsHasMore || !state.conversationsNextCursor) return;

  els.loadMoreConversationsBtn.disabled = true;
  els.loadMoreConversationsBtn.textContent = 'Loading...';
  els.conversationsMoreError.hidden = true;

  try {
    const data = await listConversations({
      before: state.conversationsNextCursor,
      limit: CONVERSATIONS_PAGE_SIZE,
    });

    const seen = new Set(state.conversations.map((c) => c.id));
    for (const conv of data.conversations) {
      if (!seen.has(conv.id)) {
        state.conversations.push(conv);
        seen.add(conv.id);
        updateLastKnownMessageId(conv.lastMessage?.id);
      }
    }
    state.conversationsNextCursor = data.nextCursor;
    state.conversationsHasMore = data.hasMore;
    syncConversationsListUI();
  } catch (err) {
    els.conversationsMoreErrorText.textContent =
      err instanceof ApiError ? err.message : 'Failed to load older conversations.';
    els.conversationsMoreError.hidden = false;
  } finally {
    els.loadMoreConversationsBtn.disabled = false;
    els.loadMoreConversationsBtn.textContent = 'Load older conversations';
  }
}

function upsertConversation(conversation) {
  const withoutExisting = state.conversations.filter((c) => c.id !== conversation.id);
  state.conversations = [conversation, ...withoutExisting];
  updateLastKnownMessageId(conversation.lastMessage?.id);
  sortConversationsByRecency();
  syncConversationsListUI();
}

function hideSearchPanel() {
  state.searchController?.abort();
  state.searchResults = [];
  els.userSearchPanel.hidden = true;
  els.searchLoading.hidden = true;
  els.searchError.hidden = true;
  els.searchEmpty.hidden = true;
  els.userSearchResults.replaceChildren();
}

function renderSearchList() {
  renderSearchResults(els.userSearchResults, state.searchResults, {
    openingUserId: state.openingUserId,
    onSelect: (user) => {
      void openUserConversation(user);
    },
  });
}

async function runUserSearch(query) {
  state.searchController?.abort();
  const controller = new AbortController();
  state.searchController = controller;

  els.userSearchPanel.hidden = false;
  els.searchLoading.hidden = false;
  els.searchError.hidden = true;
  els.searchEmpty.hidden = true;
  els.userSearchResults.replaceChildren();

  try {
    const data = await searchUsers(query, { limit: 10, signal: controller.signal });
    if (controller.signal.aborted) return;

    state.searchResults = data.users;
    els.searchLoading.hidden = true;

    if (data.users.length === 0) {
      els.searchEmptyText.textContent = `No users found for "${query}".`;
      els.searchEmpty.hidden = false;
      return;
    }

    renderSearchList();
  } catch (err) {
    if (isAbortError(err)) return;
    els.searchLoading.hidden = true;
    els.searchErrorText.textContent =
      err instanceof ApiError ? err.message : 'Unable to search users right now.';
    els.searchError.hidden = false;
  }
}

function handleSearchInput() {
  clearTimeout(state.searchTimerId);
  const raw = els.userSearchInput.value;
  const trimmed = raw.trim();
  state.searchQuery = trimmed;
  els.userSearchClear.hidden = raw.length === 0;

  if (trimmed.length === 0) {
    els.userSearchHint.hidden = true;
    hideSearchPanel();
    return;
  }

  if (trimmed.length < 2) {
    els.userSearchHint.textContent = 'Type at least 2 characters to search users.';
    els.userSearchHint.hidden = false;
    hideSearchPanel();
    return;
  }

  els.userSearchHint.hidden = true;
  state.searchTimerId = setTimeout(() => {
    void runUserSearch(trimmed);
  }, SEARCH_DEBOUNCE_MS);
}

function clearSearch() {
  clearTimeout(state.searchTimerId);
  els.userSearchInput.value = '';
  els.userSearchClear.hidden = true;
  els.userSearchHint.hidden = true;
  state.searchQuery = '';
  hideSearchPanel();
}

async function openUserConversation(user) {
  if (state.openingUserId) return;
  state.openingUserId = user.id;
  els.searchError.hidden = true;
  renderSearchList();

  try {
    const data = await findOrCreateConversation(user.id);
    const conversation = data.conversation;
    upsertConversation(conversation);
    clearSearch();
    await selectConversation(conversation);
  } catch (err) {
    els.searchErrorText.textContent =
      err instanceof ApiError ? err.message : 'Could not open conversation.';
    els.searchError.hidden = false;
  } finally {
    state.openingUserId = null;
    if (!els.userSearchPanel.hidden) {
      renderSearchList();
    }
  }
}

function syncMessagesPaginationUI() {
  const hasMessages = state.messages.length > 0;
  els.messagesPagination.hidden = !hasMessages;
  els.loadOlderMessagesBtn.hidden = !state.messagesHasMore;
  els.loadOlderMessagesBtn.disabled = state.loadingOlderMessages;
  els.loadOlderMessagesBtn.textContent = state.loadingOlderMessages
    ? 'Loading older messages...'
    : 'Load older messages';
  els.messagesStartMarker.hidden = state.messagesHasMore || !hasMessages;
}

function getPendingItemsForConversation(conversationId) {
  const queuedClientIds = new Set(
    state.sendQueue
      .filter((item) => item.conversationId === conversationId)
      .map((item) => item.clientId),
  );
  return state.messages.filter(
    (m) =>
      m.conversationId === conversationId &&
      (m.status === 'failed' || queuedClientIds.has(m.clientId)),
  );
}

async function acknowledgeReadForActiveConversation() {
  const conversationId = state.activeConversationId;
  if (!conversationId || !state.currentUser || document.visibilityState !== 'visible') {
    return;
  }

  let newestUnreadIncoming = null;
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const msg = state.messages[i];
    if (
      msg.senderId !== state.currentUser.id &&
      OBJECT_ID_PATTERN.test(msg.id || '') &&
      msg.status !== 'read'
    ) {
      newestUnreadIncoming = msg;
      break;
    }
  }

  if (!newestUnreadIncoming) return;

  const ack = await emitWithAck('message:read', {
    conversationId,
    upToMessageId: newestUnreadIncoming.id,
  });

  if (ack.ok) {
    for (const msg of state.messages) {
      if (
        msg.senderId !== state.currentUser.id &&
        OBJECT_ID_PATTERN.test(msg.id || '') &&
        msg.id <= newestUnreadIncoming.id
      ) {
        msg.status = 'read';
      }
    }
    const conv = state.conversations.find((c) => c.id === conversationId);
    if (conv) {
      conv.unreadCount = 0;
      if (conv.lastMessage && conv.lastMessage.senderId !== state.currentUser.id) {
        conv.lastMessage.status = 'read';
      }
      syncConversationsListUI();
    }
  }
}

async function acknowledgeDeliveredForMessages(messages) {
  if (!state.currentUser || !isSocketConnected()) return;

  const grouped = new Map();
  for (const msg of messages) {
    if (
      msg.senderId !== state.currentUser.id &&
      msg.status === 'sent' &&
      OBJECT_ID_PATTERN.test(msg.id || '')
    ) {
      let list = grouped.get(msg.conversationId);
      if (!list) {
        list = [];
        grouped.set(msg.conversationId, list);
      }
      list.push(msg.id);
    }
  }

  for (const [conversationId, ids] of grouped.entries()) {
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      await emitWithAck('message:delivered', {
        conversationId,
        messageIds: batch,
      });
    }
  }
}

async function loadInitialMessages(conversationId) {
  state.messagesController?.abort();
  const controller = new AbortController();
  state.messagesController = controller;

  const pendingLocal = getPendingItemsForConversation(conversationId);
  state.messages = [];
  state.messagesNextCursor = null;
  state.messagesHasMore = false;
  state.loadingOlderMessages = false;

  els.messageList.replaceChildren();
  els.messagesPagination.hidden = true;
  els.messagesOlderError.hidden = true;
  els.messagesStateWrap.hidden = false;
  els.messagesLoading.hidden = false;
  els.messagesError.hidden = true;
  els.messagesEmpty.hidden = true;

  try {
    const data = await listMessages(conversationId, {
      limit: MESSAGES_PAGE_SIZE,
      signal: controller.signal,
    });
    if (controller.signal.aborted || state.activeConversationId !== conversationId) return;

    const loaded = [...data.messages].reverse();
    for (const m of loaded) {
      updateLastKnownMessageId(m.id);
    }

    const loadedClientIds = new Set(loaded.map((m) => m.clientId));
    const remainingPending = pendingLocal.filter((m) => !loadedClientIds.has(m.clientId));

    state.messages = [...loaded, ...remainingPending];
    state.messagesNextCursor = data.nextCursor;
    state.messagesHasMore = data.hasMore;

    els.messagesLoading.hidden = true;
    renderActiveMessages();

    if (state.messages.length > 0) {
      scrollToBottom();
      await acknowledgeDeliveredForMessages(loaded);
      await acknowledgeReadForActiveConversation();
    }
  } catch (err) {
    if (isAbortError(err) || state.activeConversationId !== conversationId) return;
    els.messagesLoading.hidden = true;
    els.messagesErrorText.textContent =
      err instanceof ApiError ? err.message : 'Unable to load message history.';
    els.messagesError.hidden = false;
  }
}

async function reloadActiveHistoryOnReconnect(conversationId) {
  if (!conversationId || state.activeConversationId !== conversationId) return;

  try {
    const fetchLimit = Math.max(MESSAGES_PAGE_SIZE, state.messages.length || MESSAGES_PAGE_SIZE);
    const data = await listMessages(conversationId, {
      limit: Math.min(100, fetchLimit),
    });
    if (state.activeConversationId !== conversationId) return;

    const wasNearBottom = isNearBottom();
    const prevScrollHeight = els.messagesViewport.scrollHeight;
    const prevScrollTop = els.messagesViewport.scrollTop;

    const freshChronological = [...data.messages].reverse();
    for (const m of freshChronological) {
      updateLastKnownMessageId(m.id);
    }

    const freshMap = new Map(freshChronological.map((m) => [m.id, m]));
    const freshClientIds = new Set(freshChronological.map((m) => m.clientId));

    // Preserve any older paginated messages already loaded above the reloaded tail.
    const oldestFreshId = freshChronological[0]?.id;
    const preservedOlder = oldestFreshId
      ? state.messages.filter(
          (m) =>
            OBJECT_ID_PATTERN.test(m.id || '') &&
            m.id < oldestFreshId &&
            !freshMap.has(m.id),
        )
      : [];

    const pendingLocal = getPendingItemsForConversation(conversationId).filter(
      (m) => !freshClientIds.has(m.clientId),
    );

    state.messages = [...preservedOlder, ...freshChronological, ...pendingLocal];
    if (preservedOlder.length === 0) {
      state.messagesNextCursor = data.nextCursor;
      state.messagesHasMore = data.hasMore;
    }

    renderActiveMessages();
    if (wasNearBottom) {
      scrollToBottom();
    } else {
      els.messagesViewport.scrollTop =
        prevScrollTop + (els.messagesViewport.scrollHeight - prevScrollHeight);
    }

    await acknowledgeDeliveredForMessages(freshChronological);
    await acknowledgeReadForActiveConversation();
  } catch {
    // Keep already-rendered history if reconnect reload fails transiently.
  }
}

async function loadOlderMessages() {
  const conversationId = state.activeConversationId;
  if (
    !conversationId ||
    !state.messagesHasMore ||
    !state.messagesNextCursor ||
    state.loadingOlderMessages
  ) {
    return;
  }

  state.loadingOlderMessages = true;
  els.messagesOlderError.hidden = true;
  syncMessagesPaginationUI();

  const controller = new AbortController();
  state.messagesController = controller;

  try {
    const data = await listMessages(conversationId, {
      before: state.messagesNextCursor,
      limit: MESSAGES_PAGE_SIZE,
      signal: controller.signal,
    });
    if (controller.signal.aborted || state.activeConversationId !== conversationId) return;

    const prevScrollHeight = els.messagesViewport.scrollHeight;
    const prevScrollTop = els.messagesViewport.scrollTop;

    const existingIds = new Set(state.messages.map((m) => m.id));
    const olderChronological = [...data.messages]
      .reverse()
      .filter((m) => !existingIds.has(m.id));

    for (const m of olderChronological) {
      updateLastKnownMessageId(m.id);
    }

    state.messages = [...olderChronological, ...state.messages];
    state.messagesNextCursor = data.nextCursor;
    state.messagesHasMore = data.hasMore;

    state.loadingOlderMessages = false;
    renderActiveMessages();

    const heightDelta = els.messagesViewport.scrollHeight - prevScrollHeight;
    els.messagesViewport.scrollTop = prevScrollTop + heightDelta;

    await acknowledgeDeliveredForMessages(olderChronological);
  } catch (err) {
    if (isAbortError(err) || state.activeConversationId !== conversationId) return;
    state.loadingOlderMessages = false;
    syncMessagesPaginationUI();
    els.messagesOlderErrorText.textContent =
      err instanceof ApiError ? err.message : 'Failed to load older messages.';
    els.messagesOlderError.hidden = false;
  }
}

function emitTypingStopIfActive() {
  clearTimeout(state.outgoingTypingStopTimer);
  state.outgoingTypingStopTimer = null;

  const convId = state.outgoingTypingConvId;
  if (!convId) return;

  state.outgoingTypingConvId = null;
  state.lastTypingSentAt = 0;
  if (isSocketConnected()) {
    void emitWithAck('typing:stop', { conversationId: convId });
  }
}

function handleComposerInput() {
  const convId = state.activeConversationId;
  if (!convId) return;

  const hasText = els.messageInput.value.trim().length > 0;
  if (!hasText) {
    emitTypingStopIfActive();
    return;
  }

  const now = Date.now();
  if (
    state.outgoingTypingConvId !== convId ||
    now - state.lastTypingSentAt >= TYPING_KEEPALIVE_MS
  ) {
    if (state.outgoingTypingConvId && state.outgoingTypingConvId !== convId) {
      emitTypingStopIfActive();
    }
    state.outgoingTypingConvId = convId;
    state.lastTypingSentAt = now;
    if (isSocketConnected()) {
      void emitWithAck('typing:start', { conversationId: convId });
    }
  }

  clearTimeout(state.outgoingTypingStopTimer);
  state.outgoingTypingStopTimer = setTimeout(() => {
    emitTypingStopIfActive();
  }, TYPING_STOP_DELAY_MS);
}

function scheduleQueueDrain(delayMs) {
  clearTimeout(state.queueRetryTimerId);
  state.queueRetryTimerId = setTimeout(() => {
    void processSendQueue();
  }, delayMs);
}

function updateOptimisticMessage(clientId, patch) {
  const msg = state.messages.find((m) => m.clientId === clientId);
  if (msg) {
    Object.assign(msg, patch);
    renderActiveMessages();
  }
}

function updateConversationAfterMessage(message, { incrementUnread = false } = {}) {
  const conv = state.conversations.find((c) => c.id === message.conversationId);
  if (!conv) {
    void getConversation(message.conversationId)
      .then((data) => {
        upsertConversation(data.conversation);
      })
      .catch(() => {});
    return;
  }

  const prevLastId = conv.lastMessage?.id;
  if (!prevLastId || message.id >= prevLastId) {
    conv.lastMessage = {
      id: message.id,
      senderId: message.senderId,
      content: message.content,
      status: message.status,
      createdAt: message.createdAt,
    };
    conv.updatedAt = message.createdAt;
  }

  if (incrementUnread) {
    conv.unreadCount = (conv.unreadCount || 0) + 1;
  }

  sortConversationsByRecency();
  syncConversationsListUI();
}

async function processSendQueue() {
  if (state.drainingQueue || state.sendQueue.length === 0) return;
  state.drainingQueue = true;

  try {
    while (state.sendQueue.length > 0) {
      const item = state.sendQueue[0];
      const currentId = state.currentUser?.id;
      const tokenId = getTokenUserId();

      // Never send queued messages if account switched or token mismatches UI user.
      if (!currentId || item.ownerUserId !== currentId || (tokenId && tokenId !== currentId)) {
        state.sendQueue = [];
        showComposerNotice('');
        break;
      }

      if (!isSocketConnected()) {
        updateOptimisticMessage(item.clientId, { status: 'queued' });
        break;
      }

      const waitMs = item.nextRetryAt - Date.now();
      if (waitMs > 0) {
        scheduleQueueDrain(waitMs);
        break;
      }

      updateOptimisticMessage(item.clientId, { status: 'sending' });

      const ack = await emitWithAck('message:send', {
        conversationId: item.conversationId,
        clientId: item.clientId,
        content: item.content,
      });

      if (state.currentUser?.id !== item.ownerUserId) {
        state.sendQueue = [];
        break;
      }

      if (ack.ok) {
        state.sendQueue.shift();
        const serverMsg = ack.data.message;
        if (mergeServerMessageIntoActive(serverMsg)) {
          renderActiveMessages();
        }
        updateConversationAfterMessage(serverMsg);
        if (state.sendQueue.length === 0) {
          showComposerNotice('');
        }
        continue;
      }

      const errorCode = ack.error?.code;
      if (errorCode === 'RATE_LIMITED') {
        item.attempts += 1;
        const backoffMs = Math.min(15_000, 2_000 * 2 ** Math.min(item.attempts - 1, 3));
        item.nextRetryAt = Date.now() + backoffMs;
        updateOptimisticMessage(item.clientId, { status: 'queued' });
        showComposerNotice('Rate limit reached — queued messages will retry automatically.');
        scheduleQueueDrain(backoffMs);
        break;
      }

      if (errorCode === 'DISCONNECTED' || errorCode === 'TIMEOUT') {
        item.nextRetryAt = Date.now() + 3_000;
        updateOptimisticMessage(item.clientId, { status: 'queued' });
        if (isSocketConnected()) {
          scheduleQueueDrain(3_000);
        }
        break;
      }

      if (errorCode === 'IDENTITY_MISMATCH') {
        state.sendQueue = [];
        reloadTabForChangedAccount();
        break;
      }

      // Permanent failure (e.g. VALIDATION_ERROR, FORBIDDEN, NOT_FOUND)
      state.sendQueue.shift();
      updateOptimisticMessage(item.clientId, {
        status: 'failed',
        errorMessage: ack.error?.message || 'Failed to send message',
      });
    }
  } finally {
    state.drainingQueue = false;
  }
}

function enqueueMessage(conversationId, content, existingClientId = null) {
  if (!state.currentUser || !conversationId) return;

  const clientId = existingClientId || generateClientId();
  const nowIso = new Date().toISOString();
  const optimistic = {
    id: clientId,
    conversationId,
    senderId: state.currentUser.id,
    clientId,
    content,
    status: isSocketConnected() ? 'sending' : 'queued',
    deliveredAt: null,
    readAt: null,
    createdAt: nowIso,
  };

  if (conversationId === state.activeConversationId) {
    const existingIdx = state.messages.findIndex((m) => m.clientId === clientId);
    if (existingIdx !== -1) {
      state.messages[existingIdx] = optimistic;
    } else {
      state.messages.push(optimistic);
    }
    renderActiveMessages();
    scrollToBottom();
  }

  state.sendQueue.push({
    ownerUserId: state.currentUser.id,
    conversationId,
    clientId,
    content,
    attempts: 0,
    nextRetryAt: 0,
  });

  void processSendQueue();
}

function retryFailedMessage(msg) {
  if (!msg?.conversationId || !msg?.content) return;
  enqueueMessage(msg.conversationId, msg.content, msg.clientId);
}

function dismissFailedMessage(msg) {
  state.messages = state.messages.filter((m) => m.clientId !== msg.clientId);
  renderActiveMessages();
}

function handleMessageSubmit(event) {
  event.preventDefault();
  const conversationId = state.activeConversationId;
  if (!conversationId || !state.currentUser) return;

  const content = els.messageInput.value.trim();
  if (!content) return;

  if (content.length > MAX_MESSAGE_LENGTH) {
    showComposerNotice(`Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`);
    return;
  }

  showComposerNotice('');
  els.messageInput.value = '';
  emitTypingStopIfActive();
  enqueueMessage(conversationId, content);
}

async function syncMissedMessagesOnConnect({ isReconnect }) {
  if (!state.currentUser || !isSocketConnected()) return;

  let after = isReconnect ? state.lastSyncedMessageId || undefined : undefined;

  for (let page = 0; page < 10; page += 1) {
    const payload = after ? { after, limit: 100 } : { limit: 100 };
    const ack = await emitWithAck('messages:sync', payload);
    if (!ack.ok || !Array.isArray(ack.data?.messages)) break;

    const synced = ack.data.messages;
    if (synced.length === 0) break;

    let activeChanged = false;
    const wasNearBottom = isNearBottom();
    const batchForDelivered = [];

    for (const msg of synced) {
      updateLastKnownMessageId(msg.id);
      if (msg.senderId !== state.currentUser.id && msg.status === 'sent') {
        batchForDelivered.push(msg);
      }
      if (mergeServerMessageIntoActive(msg)) {
        activeChanged = true;
      }
      updateConversationAfterMessage(msg, {
        incrementUnread:
          isReconnect &&
          msg.senderId !== state.currentUser.id &&
          (msg.conversationId !== state.activeConversationId ||
            document.visibilityState !== 'visible'),
      });
    }

    if (activeChanged) {
      renderActiveMessages();
      if (wasNearBottom) scrollToBottom();
    }

    if (batchForDelivered.length > 0) {
      await acknowledgeDeliveredForMessages(batchForDelivered);
    }

    if (isReconnect) {
      after = synced[synced.length - 1].id;
    }
    if (!ack.data.hasMore) break;
  }
}

function handleIncomingMessageNew(payload) {
  const message = payload?.message;
  if (!message || !state.currentUser) return;

  const isMine = message.senderId === state.currentUser.id;
  const isActiveVisible =
    message.conversationId === state.activeConversationId &&
    document.visibilityState === 'visible';

  const wasNearBottom = isNearBottom();
  if (mergeServerMessageIntoActive(message)) {
    renderActiveMessages();
    if (wasNearBottom || isMine) {
      scrollToBottom();
    }
  }

  updateConversationAfterMessage(message, {
    incrementUnread: !isMine && !isActiveVisible,
  });

  if (!isMine) {
    void emitWithAck('message:delivered', {
      conversationId: message.conversationId,
      messageIds: [message.id],
    }).then(() => {
      if (
        message.conversationId === state.activeConversationId &&
        document.visibilityState === 'visible'
      ) {
        return acknowledgeReadForActiveConversation();
      }
      return undefined;
    });
  }
}

function handleIncomingMessageStatus(payload) {
  if (!payload || !state.currentUser) return;
  const { conversationId, messageIds, upToMessageId, status, byUserId } = payload;
  if (!conversationId || !status) return;

  const idSet = new Set(Array.isArray(messageIds) ? messageIds : []);

  if (conversationId === state.activeConversationId) {
    let changed = false;
    for (const msg of state.messages) {
      const matchesId = msg.id && idSet.has(msg.id);
      const matchesReadCutoff =
        status === 'read' &&
        upToMessageId &&
        msg.senderId === state.currentUser.id &&
        OBJECT_ID_PATTERN.test(msg.id || '') &&
        msg.id <= upToMessageId;

      if (matchesId || matchesReadCutoff) {
        const nextStatus = higherStatus(msg.status, status);
        if (nextStatus !== msg.status) {
          msg.status = nextStatus;
          changed = true;
        }
      }
    }
    if (changed) {
      const prevTop = els.messagesViewport.scrollTop;
      renderActiveMessages();
      els.messagesViewport.scrollTop = prevTop;
    }
  }

  const conv = state.conversations.find((c) => c.id === conversationId);
  if (conv) {
    if (status === 'read' && byUserId === state.currentUser.id) {
      conv.unreadCount = 0;
    }
    if (conv.lastMessage) {
      const lastMatchesId = idSet.has(conv.lastMessage.id);
      const lastMatchesCutoff =
        status === 'read' &&
        upToMessageId &&
        conv.lastMessage.senderId === state.currentUser.id &&
        conv.lastMessage.id <= upToMessageId;
      if (lastMatchesId || lastMatchesCutoff) {
        conv.lastMessage.status = higherStatus(conv.lastMessage.status, status);
      }
    }
    syncConversationsListUI();
  }
}

function setRemoteTyping(conversationId, isTyping) {
  const existingTimer = state.typingConversationTimers.get(conversationId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    state.typingConversationTimers.delete(conversationId);
  }

  if (isTyping) {
    const timer = setTimeout(() => {
      state.typingConversationTimers.delete(conversationId);
      syncConversationsListUI();
      const active = getActiveConversation();
      if (active?.id === conversationId) {
        renderActiveHeader(active);
      }
    }, TYPING_REMOTE_EXPIRE_MS);
    state.typingConversationTimers.set(conversationId, timer);
  }

  syncConversationsListUI();
  const active = getActiveConversation();
  if (active?.id === conversationId) {
    renderActiveHeader(active);
  }
}

function handleIncomingTypingUpdate(payload) {
  if (!payload || !state.currentUser) return;
  if (payload.userId === state.currentUser.id) return;
  setRemoteTyping(payload.conversationId, Boolean(payload.isTyping));
}

function handleIncomingPresenceUpdate(payload) {
  if (!payload || !payload.userId) return;
  let updated = false;

  for (const conv of state.conversations) {
    if (conv.participant?.id === payload.userId) {
      conv.participant.isOnline = Boolean(payload.isOnline);
      if (payload.lastSeen) {
        conv.participant.lastSeen = payload.lastSeen;
      }
      updated = true;
    }
  }

  if (updated) {
    syncConversationsListUI();
    const active = getActiveConversation();
    if (active && active.participant?.id === payload.userId) {
      renderActiveHeader(active);
    }
  }
}

function startRealtimeSocket() {
  if (!state.currentUser) return;

  connectSocket({
    expectedUserId: state.currentUser.id,
    onConnectionState: updateConnectionPill,
    onConnect: async ({ isReconnect }) => {
      await syncMissedMessagesOnConnect({ isReconnect });
      await refreshConversationsSilently();
      if (isReconnect && state.activeConversationId) {
        await reloadActiveHistoryOnReconnect(state.activeConversationId);
      } else if (state.activeConversationId) {
        await acknowledgeReadForActiveConversation();
      }
      await processSendQueue();
    },
    onMessageNew: handleIncomingMessageNew,
    onMessageStatus: handleIncomingMessageStatus,
    onTypingUpdate: handleIncomingTypingUpdate,
    onPresenceUpdate: handleIncomingPresenceUpdate,
    onIdentityMismatch: reloadTabForChangedAccount,
    onAuthError: () => redirectToLogin('expired'),
  });
}

async function selectConversation(conversation) {
  if (state.activeConversationId !== conversation.id) {
    emitTypingStopIfActive();
  }

  state.activeConversationId = conversation.id;
  window.history.replaceState(null, '', `#c=${encodeURIComponent(conversation.id)}`);

  renderActiveHeader(conversation);
  els.chatEmptyStage.hidden = true;
  els.chatThread.hidden = false;
  syncConversationsListUI();
  setSidebarOpen(false);

  await loadInitialMessages(conversation.id);
}

async function restoreConversationFromHash() {
  const match = /^#c=([0-9a-fA-F]{24})$/.exec(window.location.hash);
  if (!match) return;

  const targetId = match[1];
  const existing = state.conversations.find((c) => c.id === targetId);
  if (existing) {
    await selectConversation(existing);
    return;
  }

  try {
    const data = await getConversation(targetId);
    upsertConversation(data.conversation);
    await selectConversation(data.conversation);
  } catch {
    window.history.replaceState(null, '', '/chat.html');
  }
}

async function handleLogout() {
  emitTypingStopIfActive();
  for (const btn of els.logoutButtons) {
    if (btn) btn.disabled = true;
  }
  resetLocalSessionArtifacts();
  await logout();
  redirectToLogin('logged_out');
}

async function initializeProtectedPage() {
  els.loadingMessage.textContent = 'Verifying your session...';
  els.loadingActions.hidden = true;

  try {
    const user = await restoreSession();
    state.currentUser = user;
    renderCurrentUser(user);
    els.chatLoading.hidden = true;
    els.chatApp.hidden = false;

    await loadInitialConversations();
    await restoreConversationFromHash();
    startRealtimeSocket();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      redirectToLogin();
      return;
    }
    els.loadingMessage.textContent =
      err instanceof ApiError
        ? err.message
        : 'Unable to reach Connecta. Check your connection and try again.';
    els.loadingActions.hidden = false;
  }
}

onSessionEnded((reason) => {
  redirectToLogin(reason);
});

onSessionChanged((event) => {
  if (event.type === 'USER_CHANGED') {
    reloadTabForChangedAccount();
    return;
  }
  if (event.type === 'LOGIN') {
    if (!state.currentUser || (event.userId && event.userId !== state.currentUser.id)) {
      reloadTabForChangedAccount();
      return;
    }
    // Same account logged in elsewhere: refresh in-memory token and socket auth immediately.
    void refreshAccessToken()
      .then(() => fetchCurrentUser())
      .then((user) => {
        state.currentUser = user;
        renderCurrentUser(user);
        startRealtimeSocket();
      })
      .catch(() => {
        reloadTabForChangedAccount();
      });
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void acknowledgeReadForActiveConversation();
  }
});

els.sidebarToggle?.addEventListener('click', () => setSidebarOpen(true));
els.mobileOpenDrawerBtn?.addEventListener('click', () => {
  setSidebarOpen(true);
  els.userSearchInput?.focus();
});
els.sidebarClose?.addEventListener('click', () => setSidebarOpen(false));
els.sidebarBackdrop?.addEventListener('click', () => setSidebarOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && els.chatApp.classList.contains('sidebar-open')) {
    setSidebarOpen(false);
    els.sidebarToggle?.focus();
  }
});

els.userSearchInput?.addEventListener('input', handleSearchInput);
els.userSearchClear?.addEventListener('click', () => {
  clearSearch();
  els.userSearchInput?.focus();
});
els.userSearchClose?.addEventListener('click', clearSearch);
els.retrySearchBtn?.addEventListener('click', () => {
  if (state.searchQuery.length >= 2) {
    void runUserSearch(state.searchQuery);
  }
});

els.refreshConversationsBtn?.addEventListener('click', () => {
  void loadInitialConversations();
});
els.retryConversationsBtn?.addEventListener('click', () => {
  void loadInitialConversations();
});
els.loadMoreConversationsBtn?.addEventListener('click', () => {
  void loadMoreConversations();
});

els.retryMessagesBtn?.addEventListener('click', () => {
  if (state.activeConversationId) {
    void loadInitialMessages(state.activeConversationId);
  }
});
els.loadOlderMessagesBtn?.addEventListener('click', () => {
  void loadOlderMessages();
});
els.retryOlderMessagesBtn?.addEventListener('click', () => {
  void loadOlderMessages();
});

els.messageForm?.addEventListener('submit', handleMessageSubmit);
els.messageInput?.addEventListener('input', handleComposerInput);
els.messageInput?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    els.messageForm?.requestSubmit();
  }
});
els.messageInput?.addEventListener('blur', () => {
  emitTypingStopIfActive();
});

for (const btn of els.logoutButtons) {
  btn?.addEventListener('click', () => {
    void handleLogout();
  });
}

els.retrySessionBtn?.addEventListener('click', () => {
  void initializeProtectedPage();
});

els.refreshSessionBtn?.addEventListener('click', async () => {
  els.refreshSessionBtn.disabled = true;
  els.refreshSessionBtn.textContent = 'Refreshing...';
  try {
    await refreshAccessToken();
    const user = await fetchCurrentUser();
    state.currentUser = user;
    renderCurrentUser(user);
    showSessionStatus('Session token rotated and account verified.');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      redirectToLogin('expired');
      return;
    }
    showSessionStatus(
      err instanceof ApiError ? err.message : 'Failed to refresh session.',
      true,
    );
  } finally {
    els.refreshSessionBtn.disabled = false;
    els.refreshSessionBtn.textContent = 'Refresh session token';
  }
});

void initializeProtectedPage();
