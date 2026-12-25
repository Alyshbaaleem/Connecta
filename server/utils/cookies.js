export const REFRESH_COOKIE_NAME = 'connecta_refresh';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

/**
 * Parse an HTTP Cookie header into a key/value map without throwing on bad encoding.
 * @param {string | undefined} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return {};
  }

  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;

    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;

    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

/**
 * Cookie options for setting the rotated refresh token cookie.
 * @param {{ nodeEnv: string }} env
 * @param {number} maxAgeMs
 */
export function getRefreshCookieOptions(env, maxAgeMs) {
  return {
    httpOnly: true,
    secure: env.nodeEnv === 'production',
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    maxAge: maxAgeMs,
  };
}

/**
 * Cookie options for clearing the refresh token cookie on logout.
 * @param {{ nodeEnv: string }} env
 */
export function getClearRefreshCookieOptions(env) {
  return {
    httpOnly: true,
    secure: env.nodeEnv === 'production',
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
  };
}
