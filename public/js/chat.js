import {
  ApiError,
  fetchCurrentUser,
  findOrCreateConversation,
  getConversation,
  listConversations,
  listMessages,
  logout,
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

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const SEARCH_DEBOUNCE_MS = 250;
const CONVERSATIONS_PAGE_SIZE = 20;
const MESSAGES_PAGE_SIZE = 30;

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
};

function isAbortError(err) {
  return err instanceof DOMException && err.name === 'AbortError';
}

function redirectToLogin(reason) {
  const suffix = reason ? `?reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/login.html${suffix}`);
}

function setSidebarOpen(open) {
  els.chatApp.classList.toggle('sidebar-open', open);
  els.sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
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

function syncConversationsListUI() {
  renderConversationList(els.conversationList, state.conversations, {
    activeConversationId: state.activeConversationId,
    currentUserId: state.currentUser.id,
    onSelect: (conv) => {
      void selectConversation(conv);
    },
  });

  const hasItems = state.conversations.length > 0;
  els.conversationsEmpty.hidden = hasItems;
  els.conversationsMoreWrap.hidden = !state.conversationsHasMore;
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

function renderActiveHeader(conversation) {
  const peer = conversation.participant || {
    name: 'Unknown User',
    username: 'unknown',
    isOnline: false,
    lastSeen: null,
  };
  const displayName = peer.name || peer.username;

  els.workspaceTitle.hidden = true;
  els.activePeer.hidden = false;
  els.activePeerAvatar.textContent = getInitial(displayName);
  els.activePeerDot.className = peer.isOnline ? 'online-dot is-online' : 'online-dot';
  els.activePeerName.textContent = `${displayName} (@${peer.username})`;
  els.activePeerStatus.textContent = formatPresence(peer);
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

async function loadInitialMessages(conversationId) {
  state.messagesController?.abort();
  const controller = new AbortController();
  state.messagesController = controller;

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

    // API returns newest-first when paginating backwards; reverse to show oldest -> newest.
    state.messages = [...data.messages].reverse();
    state.messagesNextCursor = data.nextCursor;
    state.messagesHasMore = data.hasMore;

    els.messagesLoading.hidden = true;

    if (state.messages.length === 0) {
      els.messagesEmpty.hidden = false;
      return;
    }

    els.messagesStateWrap.hidden = true;
    renderMessageList(els.messageList, state.messages, state.currentUser.id);
    syncMessagesPaginationUI();
    els.messagesViewport.scrollTop = els.messagesViewport.scrollHeight;
  } catch (err) {
    if (isAbortError(err) || state.activeConversationId !== conversationId) return;
    els.messagesLoading.hidden = true;
    els.messagesErrorText.textContent =
      err instanceof ApiError ? err.message : 'Unable to load message history.';
    els.messagesError.hidden = false;
  }
}

async function loadOlderMessages() {
  const conversationId = state.activeConversationId;
  if (!conversationId || !state.messagesHasMore || !state.messagesNextCursor || state.loadingOlderMessages) {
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

    state.messages = [...olderChronological, ...state.messages];
    state.messagesNextCursor = data.nextCursor;
    state.messagesHasMore = data.hasMore;

    renderMessageList(els.messageList, state.messages, state.currentUser.id);
    state.loadingOlderMessages = false;
    syncMessagesPaginationUI();

    const heightDelta = els.messagesViewport.scrollHeight - prevScrollHeight;
    els.messagesViewport.scrollTop = prevScrollTop + heightDelta;
  } catch (err) {
    if (isAbortError(err) || state.activeConversationId !== conversationId) return;
    state.loadingOlderMessages = false;
    syncMessagesPaginationUI();
    els.messagesOlderErrorText.textContent =
      err instanceof ApiError ? err.message : 'Failed to load older messages.';
    els.messagesOlderError.hidden = false;
  }
}

async function selectConversation(conversation) {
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
  for (const btn of els.logoutButtons) {
    if (btn) btn.disabled = true;
  }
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
