import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { createAuthController } from './controllers/auth.controller.js';
import { createConversationController } from './controllers/conversation.controller.js';
import { createMessageController } from './controllers/message.controller.js';
import { createUserController } from './controllers/user.controller.js';
import { createRequireAuth } from './middleware/auth.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createDefaultRateLimiters } from './middleware/rateLimit.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createConversationRouter } from './routes/conversation.routes.js';
import { createUserRouter } from './routes/user.routes.js';
import { createAuthService } from './services/auth.service.js';
import { createConversationService } from './services/conversation.service.js';
import { createMessageService } from './services/message.service.js';
import { createUserService } from './services/user.service.js';
import { initSocketServer } from './sockets/index.js';
import { PresenceTracker } from './sockets/presence.js';
import { createCorsOptions } from './utils/validation.js';

/**
 * Build and configure the Express application without starting a network listener.
 * @param {ReturnType<import('./config/env.js').loadEnv>} env
 */
export function createApp(env, options = {}) {
  const app = express();
  const presence = options.presence ?? new PresenceTracker();
  const realtime = options.realtime ?? { emitToUser: () => {} };
  const publicDir = options.publicDir ?? path.resolve(process.cwd(), 'public');

  app.set('trust proxy', env.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'connect-src': ["'self'", 'ws:', 'wss:', ...env.allowedOrigins],
        },
      },
    }),
  );
  app.use(cors(createCorsOptions(env.allowedOrigins)));
  app.use(requestIdMiddleware);
  app.use(express.json({ limit: '16kb' }));

  const healthHandler = (_req, res) => {
    res.status(200).json({
      ok: true,
      data: {
        status: 'ok',
        timestamp: new Date().toISOString(),
      },
    });
  };
  app.get('/health', healthHandler);
  app.get('/api/v1/health', healthHandler);

  const requireAuth = createRequireAuth(env, { UserModel: options.UserModel });
  const { authRateLimiter, refreshRateLimiter, messageRateLimiter } =
    createDefaultRateLimiters(options.rateLimitOverrides);

  const authService = createAuthService({
    UserModel: options.UserModel,
    RefreshTokenModel: options.RefreshTokenModel,
  });
  const userService = createUserService({
    UserModel: options.UserModel,
    isOnline: (userId) => presence.isOnline(userId),
  });
  const conversationService = createConversationService({
    ConversationModel: options.ConversationModel,
    UserModel: options.UserModel,
    MessageModel: options.MessageModel,
    isOnline: (userId) => presence.isOnline(userId),
  });
  const messageService = createMessageService({
    ConversationModel: options.ConversationModel,
    MessageModel: options.MessageModel,
  });

  app.locals.services = {
    presence,
    realtime,
    userService,
    conversationService,
    messageService,
  };

  const authController = createAuthController(authService, env);
  const userController = createUserController(userService);
  const conversationController = createConversationController(conversationService);
  const messageController = createMessageController(messageService, realtime);

  app.use(
    '/api/v1/auth',
    createAuthRouter({
      authController,
      requireAuth,
      authRateLimiter,
      refreshRateLimiter,
    }),
  );
  app.use(
    '/api/v1/users',
    createUserRouter({
      userController,
      requireAuth,
    }),
  );
  app.use(
    '/api/v1/conversations',
    createConversationRouter({
      conversationController,
      messageController,
      requireAuth,
      messageRateLimiter,
    }),
  );

  // Serve static frontend files from public/ on the same origin when present.
  app.use(express.static(publicDir));

  app.use(notFoundHandler);
  app.use(createErrorHandler(env));

  return app;
}

/**
 * Build combined HTTP + Socket.IO server sharing presence and services.
 */
export function createServerApp(env, options = {}) {
  const app = createApp(env, options);
  const httpServer = http.createServer(app);
  const { io, presence } = initSocketServer(httpServer, env, {
    UserModel: options.UserModel,
    socketRateLimits: options.socketRateLimits,
    ...app.locals.services,
  });

  return { app, httpServer, io, presence };
}
