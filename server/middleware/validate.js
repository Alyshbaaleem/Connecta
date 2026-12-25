import { AppError } from '../utils/AppError.js';

/**
 * Validate request body, query, and/or params with Zod schemas.
 * Stores parsed values on req.validated instead of reassigning req.query (read-only in Express 5).
 * @param {{ body?: import('zod').ZodType, query?: import('zod').ZodType, params?: import('zod').ZodType }} schemas
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const validated = {};
    const details = [];

    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);
      if (!result.success) {
        for (const issue of result.error.issues) {
          details.push({
            field: issue.path.length > 0 ? issue.path.join('.') : part,
            message: issue.message,
          });
        }
      } else {
        validated[part] = result.data;
      }
    }

    if (details.length > 0) {
      return next(
        new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', details),
      );
    }

    req.validated = validated;
    next();
  };
}
