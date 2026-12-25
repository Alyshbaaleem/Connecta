import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { objectIdSchema } from '../utils/validation.js';

const searchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(2, 'Search query must be at least 2 characters')
    .max(30, 'Search query is too long'),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});

const userIdParamsSchema = z.object({
  userId: objectIdSchema,
});

/**
 * Create the /api/v1/users router.
 */
export function createUserRouter({ userController, requireAuth }) {
  const router = Router();

  router.use(requireAuth);
  router.get('/search', validate({ query: searchQuerySchema }), userController.search);
  router.get('/:userId', validate({ params: userIdParamsSchema }), userController.getById);

  return router;
}
