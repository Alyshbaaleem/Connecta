import { ApiError, onSessionChanged, refreshAccessToken, signup } from './api.js';
import {
  applyServerFieldErrors,
  clearAllServerFieldErrors,
  initAccessibleFormValidation,
  initPasswordToggle,
} from './validation.js';

const form = document.getElementById('signup-form');
const alertBox = document.getElementById('auth-alert');
const submitBtn = document.getElementById('signup-submit');
const passwordInput = document.getElementById('password');
const togglePasswordBtn = document.getElementById('toggle-password');

function showAlert(text) {
  alertBox.textContent = text;
  alertBox.hidden = false;
}

function hideAlert() {
  alertBox.textContent = '';
  alertBox.hidden = true;
}

function setSubmitting(busy) {
  submitBtn.disabled = busy;
  submitBtn.textContent = busy ? 'Creating account...' : 'Create account';
}

initAccessibleFormValidation(form);
initPasswordToggle(passwordInput, togglePasswordBtn);

onSessionChanged((event) => {
  if (event.type === 'LOGIN') {
    window.location.replace('/chat.html');
  }
});

// Redirect to protected chat page if a valid refresh session already exists.
refreshAccessToken()
  .then(() => {
    window.location.replace('/chat.html');
  })
  .catch(() => {
    // No active session; remain on signup page.
  });

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideAlert();
  clearAllServerFieldErrors(form);

  const name = form.elements.namedItem('name').value.trim();
  const username = form.elements.namedItem('username').value.trim().toLowerCase();
  const email = form.elements.namedItem('email').value.trim().toLowerCase();
  const password = passwordInput.value;

  setSubmitting(true);
  try {
    await signup({ name, username, email, password });
    window.location.assign('/chat.html');
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'VALIDATION_ERROR' && err.details.length > 0) {
        const firstInvalid = applyServerFieldErrors(form, err.details);
        firstInvalid?.focus();
      }
      showAlert(err.message);
    } else {
      showAlert('Network error. Please check your connection and try again.');
    }
    setSubmitting(false);
  }
});
