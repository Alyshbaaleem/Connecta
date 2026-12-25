import crypto from 'node:crypto';

/**
 * Attach a unique correlation ID to every request and response.
 */
export function requestIdMiddleware(req, res, next) {
  const id = `req_${crypto.randomUUID()}`;
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}
