// Accessible form validation synchronized with :user-invalid (with fallback) and server errors.

const announcer = document.createElement('div');
announcer.setAttribute('aria-live', 'polite');
announcer.classList.add('visually-hidden');
document.body.append(announcer);

let announceTimer;
let announcedField;

const flagged = new WeakSet();
const announced = new WeakSet();
const fallbackDirty = new WeakMap();

const linkError = (el, shown) => {
  const errorId = el.dataset?.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
};

const spokenText = (node) => {
  const copy = node.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
    n.replaceWith(`${n.getAttribute('aria-label')}: `);
  });
  return copy.textContent.replace(/\s+/g, ' ').trim();
};

const announceError = (el) => {
  const errorEl = document.getElementById(el.dataset.error);
  if (!errorEl) return;
  const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
  clearTimeout(announceTimer);
  announcer.textContent = '';
  announcedField = el;
  announceTimer = setTimeout(() => {
    announcer.textContent = label + spokenText(errorEl);
  }, 500);
};

const supportsUserInvalid = () =>
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('selector(:user-invalid)');

const syncNativeAria = (el, announce = false) => {
  if (!el.matches?.('input, select, textarea')) return;
  const invalid = el.matches(':user-invalid') || el.classList.contains('server-invalid');

  if (invalid) {
    if (announce && !announced.has(el)) {
      announceError(el);
      announced.add(el);
    }
    el.setAttribute('aria-invalid', 'true');
    linkError(el, true);
    flagged.add(el);
  } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
    el.setAttribute('aria-invalid', 'false');
    linkError(el, false);
    flagged.delete(el);
    announced.delete(el);
    if (announcedField === el) {
      clearTimeout(announceTimer);
      announcer.textContent = '';
    }
  }
};

const updateFallbackField = (input, announce = false) => {
  const isValid = input.validity.valid && !input.classList.contains('server-invalid');
  input.classList.toggle('user-invalid-fallback', !isValid);
  input.classList.toggle('user-valid-fallback', isValid);
  input.setAttribute('aria-invalid', isValid ? 'false' : 'true');
  linkError(input, !isValid);

  if (!isValid && announce && !announced.has(input)) {
    announceError(input);
    announced.add(input);
  } else if (isValid) {
    announced.delete(input);
    if (announcedField === input) {
      clearTimeout(announceTimer);
      announcer.textContent = '';
    }
  }
};

export function clearServerFieldError(input) {
  if (!input?.classList?.contains('server-invalid')) return;
  input.classList.remove('server-invalid');
  const errorEl = input.dataset?.error ? document.getElementById(input.dataset.error) : null;
  if (errorEl && errorEl.dataset.defaultMessage) {
    errorEl.textContent = errorEl.dataset.defaultMessage;
  }
}

export function clearAllServerFieldErrors(form) {
  for (const el of form.elements) {
    clearServerFieldError(el);
  }
}

/**
 * Display API_CONTRACT validation details on matching form controls using textContent only.
 */
export function applyServerFieldErrors(form, details) {
  if (!Array.isArray(details) || details.length === 0) return null;

  let firstInvalid = null;
  for (const item of details) {
    const fieldName = item?.field;
    const message = item?.message;
    if (!fieldName || !message) continue;

    const input = form.elements.namedItem(fieldName);
    if (!(input instanceof HTMLElement)) continue;

    const errorEl = input.dataset?.error ? document.getElementById(input.dataset.error) : null;
    if (errorEl) {
      if (!errorEl.dataset.defaultMessage) {
        errorEl.dataset.defaultMessage = errorEl.textContent;
      }
      errorEl.textContent = message;
    }

    input.classList.add('server-invalid');
    input.setAttribute('aria-invalid', 'true');
    linkError(input, true);

    if (!firstInvalid) {
      firstInvalid = input;
    }
  }

  return firstInvalid;
}

/**
 * Initialize accessible interaction-deferred validation for a form element.
 */
export function initAccessibleFormValidation(form) {
  const nativeSupported = supportsUserInvalid();

  form.querySelectorAll('input, select, textarea').forEach((el) => {
    const errorEl = el.dataset?.error ? document.getElementById(el.dataset.error) : null;
    if (errorEl && !errorEl.dataset.defaultMessage) {
      errorEl.dataset.defaultMessage = errorEl.textContent;
    }
    if (nativeSupported) {
      syncNativeAria(el);
    } else if (!el.hasAttribute('aria-invalid')) {
      el.setAttribute('aria-invalid', 'false');
    }
  });

  if (nativeSupported) {
    form.addEventListener('blur', (e) => syncNativeAria(e.target, true), true);
    form.addEventListener('input', (e) => {
      clearServerFieldError(e.target);
      if (e.target.hasAttribute?.('aria-invalid')) {
        syncNativeAria(e.target);
      }
    });
    form.addEventListener('change', (e) => syncNativeAria(e.target, true), true);
    form.addEventListener(
      'invalid',
      (e) => {
        announced.add(e.target);
        syncNativeAria(e.target);
      },
      true,
    );
    form.addEventListener(
      'reset',
      () => {
        setTimeout(() => {
          clearAllServerFieldErrors(form);
          [...form.elements].forEach((el) => syncNativeAria(el));
        });
      },
      true,
    );
    return;
  }

  const handleFallback = (event) => {
    const input = event.target;
    if (event.type === 'reset') {
      clearAllServerFieldErrors(form);
      for (const control of form.elements) {
        fallbackDirty.delete(control);
        control.classList.remove('user-invalid-fallback', 'user-valid-fallback');
        if (control.matches?.('input, select, textarea')) {
          control.setAttribute('aria-invalid', 'false');
        }
        if (control.dataset?.error) linkError(control, false);
      }
      return;
    }

    if (!input.checkValidity) return;

    if (event.type === 'invalid') {
      fallbackDirty.set(input, { hasInteracted: true, hasBlurred: true });
      updateFallbackField(input, false);
      return;
    }

    if (event.type === 'input' || event.type === 'change') {
      clearServerFieldError(input);
      const state = fallbackDirty.get(input) || { hasInteracted: false, hasBlurred: false };
      state.hasInteracted = true;
      fallbackDirty.set(input, state);
      if (state.hasBlurred) {
        updateFallbackField(input, event.type === 'change');
      }
    } else if (event.type === 'blur') {
      const state = fallbackDirty.get(input) || { hasInteracted: false, hasBlurred: false };
      state.hasBlurred = true;
      fallbackDirty.set(input, state);
      if (state.hasInteracted) {
        updateFallbackField(input, true);
      }
    }
  };

  form.addEventListener('blur', handleFallback, true);
  form.addEventListener('input', handleFallback);
  form.addEventListener('change', handleFallback);
  form.addEventListener('invalid', handleFallback, true);
  form.addEventListener('reset', handleFallback, true);
}

/**
 * Attach a Show/Hide password toggle button to a password field.
 */
export function initPasswordToggle(input, toggleBtn) {
  if (!input || !toggleBtn) return;
  toggleBtn.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggleBtn.textContent = showing ? 'Show' : 'Hide';
    toggleBtn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    toggleBtn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });
}
