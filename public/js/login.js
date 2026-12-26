import { ApiError, login, onSessionChanged, refreshAccessToken } from './api.js';
import {
  applyServerFieldErrors,
  clearAllServerFieldErrors,
  initAccessibleFormValidation,
  initPasswordToggle,
} from './validation.js';

const form = document.getElementById('login-form');
const alertBox = document.getElementById('auth-alert');
const submitBtn = document.getElementById('login-submit');
const passwordInput = document.getElementById('password');
const togglePasswordBtn = document.getElementById('toggle-password');

const REASON_MESSAGES = {
  logged_out: { type: 'info', text: 'You have been signed out.' },
  expired: { type: 'error', text: 'Your session expired. Please sign in again.' },
};

function showAlert(text, variant = 'error') {
  alertBox.className = `alert ${variant === 'info' ? 'alert-info' : 'alert-error'}`;
  alertBox.textContent = text;
  alertBox.hidden = false;
}

function hideAlert() {
  alertBox.textContent = '';
  alertBox.hidden = true;
}

function setSubmitting(busy) {
  submitBtn.disabled = busy;
  submitBtn.textContent = busy ? 'Signing in...' : 'Sign in';
}

initAccessibleFormValidation(form);
initPasswordToggle(passwordInput, togglePasswordBtn);

onSessionChanged((event) => {
  if (event.type === 'LOGIN') {
    window.location.replace('/chat.html');
  }
});

const params = new URLSearchParams(window.location.search);
const reason = params.get('reason');
if (reason && Object.hasOwn(REASON_MESSAGES, reason)) {
  const info = REASON_MESSAGES[reason];
  showAlert(info.text, info.type);
} else {
  // Redirect to protected chat page if a valid refresh session already exists.
  refreshAccessToken()
    .then(() => {
      window.location.replace('/chat.html');
    })
    .catch(() => {
      // No active session; remain on login page.
    });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideAlert();
  clearAllServerFieldErrors(form);

  const identifier = form.elements.namedItem('identifier').value.trim().toLowerCase();
  const password = passwordInput.value;

  setSubmitting(true);
  try {
    await login({ identifier, password });
    window.location.assign('/chat.html');
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'VALIDATION_ERROR' && err.details.length > 0) {
        const firstInvalid = applyServerFieldErrors(form, err.details);
        firstInvalid?.focus();
      }
      showAlert(err.message, 'error');
    } else {
      showAlert('Network error. Please check your connection and try again.', 'error');
    }
    setSubmitting(false);
  }
});
