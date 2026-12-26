import {
  ApiError,
  fetchCurrentUser,
  logout,
  onSessionEnded,
  refreshAccessToken,
  restoreSession,
} from './api.js';

const chatLoading = document.getElementById('chat-loading');
const loadingMessage = document.getElementById('loading-message');
const loadingActions = document.getElementById('loading-actions');
const retrySessionBtn = document.getElementById('retry-session-btn');
const chatApp = document.getElementById('chat-app');

const sidebarToggle = document.getElementById('sidebar-toggle');
const sidebarClose = document.getElementById('sidebar-close');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');

const userAvatar = document.getElementById('user-avatar');
const userName = document.getElementById('user-name');
const userHandle = document.getElementById('user-handle');
const welcomeName = document.getElementById('welcome-name');
const detailName = document.getElementById('detail-name');
const detailUsername = document.getElementById('detail-username');
const detailEmail = document.getElementById('detail-email');
const detailJoined = document.getElementById('detail-joined');

const sessionStatusAlert = document.getElementById('session-status-alert');
const refreshSessionBtn = document.getElementById('refresh-session-btn');
const logoutButtons = [
  document.getElementById('sidebar-logout-btn'),
  document.getElementById('topbar-logout-btn'),
  document.getElementById('panel-logout-btn'),
];

function redirectToLogin(reason) {
  const suffix = reason ? `?reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/login.html${suffix}`);
}

function setSidebarOpen(open) {
  chatApp.classList.toggle('sidebar-open', open);
  sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function formatDate(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function renderUser(user) {
  const displayName = user.name || user.username || 'User';
  const initial = Array.from(displayName.trim())[0]?.toUpperCase() || '?';

  userAvatar.textContent = initial;
  userName.textContent = displayName;
  userHandle.textContent = `@${user.username}`;
  welcomeName.textContent = displayName;
  detailName.textContent = displayName;
  detailUsername.textContent = `@${user.username}`;
  detailEmail.textContent = user.email || '—';
  detailJoined.textContent = formatDate(user.createdAt);
}

function showSessionStatus(text, isError = false) {
  sessionStatusAlert.className = `alert ${isError ? 'alert-error' : 'alert-success'}`;
  sessionStatusAlert.textContent = text;
  sessionStatusAlert.hidden = false;
}

async function handleLogout() {
  for (const btn of logoutButtons) {
    if (btn) btn.disabled = true;
  }
  await logout();
  redirectToLogin('logged_out');
}

async function initializeProtectedPage() {
  loadingMessage.textContent = 'Verifying your session...';
  loadingActions.hidden = true;

  try {
    const user = await restoreSession();
    renderUser(user);
    chatLoading.hidden = true;
    chatApp.hidden = false;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      redirectToLogin();
      return;
    }
    loadingMessage.textContent =
      err instanceof ApiError
        ? err.message
        : 'Unable to reach Connecta. Check your connection and try again.';
    loadingActions.hidden = false;
  }
}

onSessionEnded((reason) => {
  redirectToLogin(reason);
});

sidebarToggle?.addEventListener('click', () => setSidebarOpen(true));
sidebarClose?.addEventListener('click', () => setSidebarOpen(false));
sidebarBackdrop?.addEventListener('click', () => setSidebarOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && chatApp.classList.contains('sidebar-open')) {
    setSidebarOpen(false);
    sidebarToggle?.focus();
  }
});

for (const btn of logoutButtons) {
  btn?.addEventListener('click', () => {
    void handleLogout();
  });
}

retrySessionBtn?.addEventListener('click', () => {
  void initializeProtectedPage();
});

refreshSessionBtn?.addEventListener('click', async () => {
  refreshSessionBtn.disabled = true;
  refreshSessionBtn.textContent = 'Refreshing...';
  try {
    await refreshAccessToken();
    const user = await fetchCurrentUser();
    renderUser(user);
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
    refreshSessionBtn.disabled = false;
    refreshSessionBtn.textContent = 'Refresh session token';
  }
});

void initializeProtectedPage();
