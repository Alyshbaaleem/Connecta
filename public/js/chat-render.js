// Pure DOM rendering helpers for Phase 3 (textContent only, no HTML strings).

const STATUS_TICKS = {
  pending: 'Pending',
  sending: 'Pending',
  sent: '✓ Sent',
  delivered: '✓✓ Delivered',
  read: '✓✓ Read',
  failed: 'Failed',
};

export function getInitial(name, fallback = '?') {
  const trimmed = (name || '').trim();
  return Array.from(trimmed)[0]?.toUpperCase() || fallback;
}

export function formatDateTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatShortTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function formatPresence(user) {
  if (!user) return '';
  if (user.isOnline) return 'Online';
  if (!user.lastSeen) return 'Offline';
  return `Last seen ${formatDateTime(user.lastSeen)}`;
}

function getDayKey(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatDayLabel(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
  }).format(date);
}

function createAvatarNode(name, isOnline) {
  const wrap = document.createElement('div');
  wrap.className = 'avatar-wrap';

  const avatar = document.createElement('div');
  avatar.className = 'user-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = getInitial(name);

  const dot = document.createElement('span');
  dot.className = isOnline ? 'online-dot is-online' : 'online-dot';
  dot.setAttribute('aria-hidden', 'true');

  wrap.append(avatar, dot);
  return wrap;
}

export function renderSearchResults(listEl, users, { openingUserId, onSelect }) {
  listEl.replaceChildren();
  const fragment = document.createDocumentFragment();

  for (const user of users) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'user-result-btn';
    btn.disabled = openingUserId === user.id;

    const body = document.createElement('div');
    body.className = 'item-body';

    const topRow = document.createElement('div');
    topRow.className = 'item-top-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'item-name';
    nameEl.textContent = user.name || user.username;

    const statusEl = document.createElement('span');
    statusEl.className = 'item-sub';
    statusEl.textContent = openingUserId === user.id ? 'Opening...' : user.isOnline ? 'Online' : '';

    topRow.append(nameEl, statusEl);

    const handleEl = document.createElement('div');
    handleEl.className = 'item-preview';
    handleEl.textContent = `@${user.username}`;

    body.append(topRow, handleEl);
    btn.append(createAvatarNode(user.name || user.username, user.isOnline), body);
    btn.addEventListener('click', () => onSelect(user));

    li.append(btn);
    fragment.append(li);
  }

  listEl.append(fragment);
}

export function renderConversationList(
  listEl,
  conversations,
  { activeConversationId, currentUserId, typingConversationIds, onSelect },
) {
  listEl.replaceChildren();
  const fragment = document.createDocumentFragment();

  for (const conv of conversations) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = conv.id === activeConversationId;
    btn.className = isActive ? 'conversation-btn is-active' : 'conversation-btn';
    if (isActive) {
      btn.setAttribute('aria-current', 'true');
    }

    const participant = conv.participant || { name: 'Unknown', username: 'unknown', isOnline: false };
    const body = document.createElement('div');
    body.className = 'item-body';

    const topRow = document.createElement('div');
    topRow.className = 'item-top-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'item-name';
    nameEl.textContent = participant.name || participant.username;

    const timeEl = document.createElement('span');
    timeEl.className = 'item-time';
    timeEl.textContent = formatShortTime(conv.lastMessage?.createdAt || conv.updatedAt);

    topRow.append(nameEl, timeEl);

    const bottomRow = document.createElement('div');
    bottomRow.className = 'item-bottom-row';

    const isTyping = typingConversationIds?.has(conv.id);
    const previewEl = document.createElement('span');
    previewEl.className = isTyping ? 'item-preview is-typing' : 'item-preview';

    if (isTyping) {
      previewEl.textContent = 'Typing...';
    } else if (conv.lastMessage) {
      const prefix = conv.lastMessage.senderId === currentUserId ? 'You: ' : '';
      previewEl.textContent = `${prefix}${conv.lastMessage.content}`;
    } else {
      previewEl.textContent = `@${participant.username} — No messages yet`;
    }

    bottomRow.append(previewEl);

    if (conv.unreadCount > 0) {
      const badge = document.createElement('span');
      badge.className = 'unread-badge';
      badge.textContent = String(conv.unreadCount);
      badge.setAttribute('aria-label', `${conv.unreadCount} unread messages`);
      bottomRow.append(badge);
    }

    body.append(topRow, bottomRow);
    btn.append(createAvatarNode(participant.name || participant.username, participant.isOnline), body);
    btn.addEventListener('click', () => onSelect(conv));

    li.append(btn);
    fragment.append(li);
  }

  listEl.append(fragment);
}

export function renderMessageList(
  listEl,
  messages,
  currentUserId,
  { onRetryFailed, onDismissFailed } = {},
) {
  listEl.replaceChildren();
  const fragment = document.createDocumentFragment();
  let previousDayKey = '';

  for (const msg of messages) {
    const dayKey = getDayKey(msg.createdAt);
    if (dayKey && dayKey !== previousDayKey) {
      previousDayKey = dayKey;
      const divider = document.createElement('li');
      divider.className = 'message-day-divider';
      divider.textContent = formatDayLabel(msg.createdAt);
      fragment.append(divider);
    }

    const isOutgoing = msg.senderId === currentUserId;
    const isFailed = msg.status === 'failed';
    const item = document.createElement('li');
    item.className = [
      'message-item',
      isOutgoing ? 'is-outgoing' : 'is-incoming',
      isFailed ? 'is-failed' : '',
    ]
      .filter(Boolean)
      .join(' ');
    item.dataset.messageId = msg.id || msg.clientId;

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';

    const contentEl = document.createElement('p');
    contentEl.className = 'message-text';
    contentEl.textContent = msg.content;

    const metaEl = document.createElement('div');
    metaEl.className = 'message-meta';

    const timeEl = document.createElement('time');
    const parsedTime = msg.createdAt ? new Date(msg.createdAt) : null;
    if (parsedTime && !Number.isNaN(parsedTime.getTime())) {
      timeEl.dateTime = msg.createdAt;
      timeEl.textContent = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(
        parsedTime,
      );
    } else {
      timeEl.textContent = '';
    }
    metaEl.append(timeEl);

    if (isOutgoing) {
      const statusEl = document.createElement('span');
      const statusClass =
        msg.status === 'read'
          ? 'message-status is-read'
          : msg.status === 'pending' || msg.status === 'sending'
            ? 'message-status is-pending'
            : 'message-status';
      statusEl.className = statusClass;
      statusEl.textContent = STATUS_TICKS[msg.status] || msg.status;
      metaEl.append(statusEl);
    }

    bubble.append(contentEl, metaEl);

    if (isFailed) {
      const errorRow = document.createElement('div');
      errorRow.className = 'message-error-actions';

      const errLabel = document.createElement('span');
      errLabel.textContent = msg.errorMessage || 'Could not send';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-secondary btn-compact';
      retryBtn.textContent = 'Retry';
      retryBtn.addEventListener('click', () => onRetryFailed?.(msg));

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-ghost btn-compact';
      dismissBtn.textContent = 'Remove';
      dismissBtn.addEventListener('click', () => onDismissFailed?.(msg));

      errorRow.append(errLabel, retryBtn, dismissBtn);
      bubble.append(errorRow);
    }

    item.append(bubble);
    fragment.append(item);
  }

  listEl.append(fragment);
}
