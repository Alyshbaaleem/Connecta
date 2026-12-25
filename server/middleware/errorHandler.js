import { AppError } from '../utils/AppError.js';

/**
 * Catch-all 404 handler for unmatched routes.
 */
export function notFoundHandler(_req, _res, next) {
  next(new AppError(404, 'NOT_FOUND', 'Route not found'));
}

/**
 * Global Express error handler producing the API_CONTRACT error envelope.
 * @param {{ nodeEnv: string }} env
 */
export function createErrorHandler(env) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    const requestId = req.id ?? null;

    if (err instanceof AppError) {
      const errorPayload = {
        code: err.code,
        message: err.message,
      };
      if (err.details && err.details.length > 0) {
        errorPayload.details = err.details;
      }
      if (requestId) {
        errorPayload.requestId = requestId;
      }
      return res.status(err.statusCode).json({ ok: false, error: errorPayload });
    }

    // Malformed or oversized JSON request body
    if (err instanceof SyntaxError && err.type === 'entity.parse.failed') {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'BAD_REQUEST',
          message: 'Malformed JSON body',
          ...(requestId ? { requestId } : {}),
        },
      });
    }

    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({
        ok: false,
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds size limit',
          ...(requestId ? { requestId } : {}),
        },
      });
    }

    // MongoDB duplicate key error
    if (err && err.code === 11000) {
      const fields = Object.keys(err.keyPattern ?? err.keyValue ?? {});
      const fieldLabel = fields[0] ?? 'field';
      return res.status(409).json({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: `${fieldLabel} is already in use`,
          ...(requestId ? { requestId } : {}),
        },
      });
    }

    // Mongoose validation or invalid ObjectId cast error
    if (err && (err.name === 'ValidationError' || err.name === 'CastError')) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid input data',
          ...(requestId ? { requestId } : {}),
        },
      });
    }

    if (env.nodeEnv !== 'test') {
      console.error(`[${requestId ?? 'no-req-id'}] Unhandled error:`, err);
    }

    return res.status(500).json({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        ...(requestId ? { requestId } : {}),
      },
    });
  };
}
