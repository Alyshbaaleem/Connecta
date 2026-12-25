import { AppError } from '../utils/AppError.js';

/**
 * Per-socket fixed-window rate limiter for Socket.IO events.
 */
export class SocketRateLimiter {
  /**
   * @param {Record<string, { windowMs?: number, limit?: number }>} [rules]
   */
  constructor(rules = {}) {
    this.rules = {
      'message:send': { windowMs: 10_000, limit: 20, ...rules['message:send'] },
      'message:delivered': {
        windowMs: 10_000,
        limit: 40,
        ...rules['message:delivered'],
      },
      'message:read': { windowMs: 10_000, limit: 40, ...rules['message:read'] },
      'messages:sync': { windowMs: 10_000, limit: 15, ...rules['messages:sync'] },
      'typing:start': { windowMs: 10_000, limit: 30, ...rules['typing:start'] },
      'typing:stop': { windowMs: 10_000, limit: 30, ...rules['typing:stop'] },
    };
    /** @type {Map<string, { count: number, resetAt: number }>} */
    this.buckets = new Map();
  }

  /**
   * Consume one event quota for the given socket; throws AppError(429) when exceeded.
   * @param {string} socketId
   * @param {string} eventName
   * @param {number} [now]
   */
  consume(socketId, eventName, now = Date.now()) {
    const rule = this.rules[eventName];
    if (!rule) return;

    const key = `${socketId}:${eventName}`;
    const entry = this.buckets.get(key);

    if (!entry || now >= entry.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
      return;
    }

    if (entry.count >= rule.limit) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many socket events, please slow down',
      );
    }

    entry.count += 1;
  }

  /**
   * Remove rate-limit entries when a socket disconnects to prevent memory growth.
   * @param {string} socketId
   */
  clearSocket(socketId) {
    const prefix = `${socketId}:`;
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) {
        this.buckets.delete(key);
      }
    }
  }
}
