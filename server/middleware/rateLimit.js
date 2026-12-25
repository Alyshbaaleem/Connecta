import { rateLimit } from 'express-rate-limit';
import { AppError } from '../utils/AppError.js';

/**
 * Build a rate limiter middleware matching API_CONTRACT.md error format.
 * @param {{ windowMs: number, limit: number, message?: string }} options
 */
export function createRateLimiter({
  windowMs,
  limit,
  message = 'Too many requests, please try again later',
}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(new AppError(429, 'RATE_LIMITED', message));
    },
  });
}

/**
 * Default rate limiters for authentication endpoints.
 */
export function createDefaultRateLimiters(overrides = {}) {
  const authWindowMs = overrides.authWindowMs ?? 15 * 60 * 1000;
  const authLimit = overrides.authLimit ?? 20;
  const refreshWindowMs = overrides.refreshWindowMs ?? 15 * 60 * 1000;
  const refreshLimit = overrides.refreshLimit ?? 60;

  return {
    authRateLimiter: createRateLimiter({
      windowMs: authWindowMs,
      limit: authLimit,
      message: 'Too many authentication attempts, please try again later',
    }),
    refreshRateLimiter: createRateLimiter({
      windowMs: refreshWindowMs,
      limit: refreshLimit,
      message: 'Too many session requests, please try again later',
    }),
    messageRateLimiter: createRateLimiter({
      windowMs: overrides.messageWindowMs ?? 60 * 1000,
      limit: overrides.messageLimit ?? 60,
      message: 'Too many messages sent, please slow down',
    }),
  };
}
