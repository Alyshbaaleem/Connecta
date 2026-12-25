import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';

const signupBodySchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(50, 'Name is too long'),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9_]{3,30}$/,
      'Username must be 3-30 lowercase letters, numbers, or underscores',
    ),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email('Invalid email address')),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password is too long'),
});

const loginBodySchema = z.object({
  identifier: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Username or email is required')
    .max(254),
  password: z.string().min(1, 'Password is required').max(128),
});

/**
 * Create the /api/v1/auth router.
 */
export function createAuthRouter({
  authController,
  requireAuth,
  authRateLimiter,
  refreshRateLimiter,
}) {
  const router = Router();

  router.post(
    '/signup',
    authRateLimiter,
    validate({ body: signupBodySchema }),
    authController.signup,
  );
  router.post(
    '/login',
    authRateLimiter,
    validate({ body: loginBodySchema }),
    authController.login,
  );
  router.post('/refresh', refreshRateLimiter, authController.refresh);
  router.post('/logout', refreshRateLimiter, authController.logout);
  router.get('/me', requireAuth, authController.me);

  return router;
}
