import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { createAuthController } from './controllers/auth.controller.js';
import { createRequireAuth } from './middleware/auth.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createDefaultRateLimiters } from './middleware/rateLimit.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createAuthService } from './services/auth.service.js';

/**
 * Build and configure the Express application without starting a network listener.
 * @param {ReturnType<import('./config/env.js').loadEnv>} env
 * @param {{ UserModel?: any, RefreshTokenModel?: any, rateLimitOverrides?: any }} [options]
 */
export function createApp(env, options = {}) {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: env.clientOrigin,
      credentials: true,
    }),
  );
  app.use(requestIdMiddleware);
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/v1/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      data: {
        status: 'ok',
        timestamp: new Date().toISOString(),
      },
    });
  });

  const authService = createAuthService({
    UserModel: options.UserModel,
    RefreshTokenModel: options.RefreshTokenModel,
  });
  const authController = createAuthController(authService, env);
  const requireAuth = createRequireAuth(env, { UserModel: options.UserModel });
  const { authRateLimiter, refreshRateLimiter } = createDefaultRateLimiters(
    options.rateLimitOverrides,
  );

  app.use(
    '/api/v1/auth',
    createAuthRouter({
      authController,
      requireAuth,
      authRateLimiter,
      refreshRateLimiter,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(env));

  return app;
}
