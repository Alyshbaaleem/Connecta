import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError } from './AppError.js';

const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * Convert a duration string like "15m" or "7d" to milliseconds.
 * @param {string} duration
 * @returns {number}
 */
export function parseDurationMs(duration) {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(duration);
  if (!match) {
    throw new Error(`Unsupported duration format: ${duration}`);
  }
  return Number(match[1]) * UNIT_MS[match[2]];
}

/**
 * Hash a high-entropy token with SHA-256 for database storage.
 * @param {string} token
 * @returns {string}
 */
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Issue a short-lived access JWT.
 */
export function signAccessToken(user, env) {
  return jwt.sign(
    {
      sub: String(user.id ?? user._id),
      username: user.username,
      type: 'access',
    },
    env.jwtAccessSecret,
    {
      algorithm: 'HS256',
      expiresIn: env.jwtAccessExpiresIn,
    },
  );
}

/**
 * Verify an access JWT and return its decoded claims.
 */
export function verifyAccessToken(token, env) {
  try {
    const payload = jwt.verify(token, env.jwtAccessSecret, {
      algorithms: ['HS256'],
    });
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.type !== 'access' ||
      typeof payload.sub !== 'string'
    ) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid access token');
    }
    return payload;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
  }
}

/**
 * Issue a refresh JWT bound to a token family and unique jti.
 */
export function signRefreshToken({ userId, familyId, jti }, env) {
  return jwt.sign(
    {
      sub: String(userId),
      familyId,
      jti,
      type: 'refresh',
    },
    env.jwtRefreshSecret,
    {
      algorithm: 'HS256',
      expiresIn: env.jwtRefreshExpiresIn,
    },
  );
}

/**
 * Verify a refresh JWT and return its decoded claims.
 */
export function verifyRefreshToken(token, env) {
  try {
    const payload = jwt.verify(token, env.jwtRefreshSecret, {
      algorithms: ['HS256'],
    });
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.type !== 'refresh' ||
      typeof payload.sub !== 'string' ||
      typeof payload.familyId !== 'string' ||
      typeof payload.jti !== 'string'
    ) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid refresh token');
    }
    return payload;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired refresh token');
  }
}
