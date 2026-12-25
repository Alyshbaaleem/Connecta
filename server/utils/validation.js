import { z } from 'zod';
import { AppError } from './AppError.js';

export const MAX_MESSAGE_LENGTH = 4000;

export const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{24}$/, 'Invalid ID format');

/**
 * Shared CORS options enforcing an explicit origin allowlist for HTTP and Socket.IO.
 * @param {readonly string[]} allowedOrigins
 */
export function createCorsOptions(allowedOrigins) {
  return {
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new AppError(403, 'FORBIDDEN', 'Origin not allowed by CORS'));
    },
    credentials: true,
  };
}

/**
 * Escape user input before building a RegExp to prevent ReDoS.
 * @param {string} value
 */
export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Format an error into the Socket.IO acknowledgement failure envelope.
 * @param {unknown} err
 */
export function toSocketErrorResponse(err) {
  if (err instanceof AppError) {
    return {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details && err.details.length > 0 ? { details: err.details } : {}),
      },
    };
  }

  return {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    },
  };
}
