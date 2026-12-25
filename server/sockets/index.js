import { Server } from 'socket.io';
import { z } from 'zod';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';
import {
  createCorsOptions,
  MAX_MESSAGE_LENGTH,
  objectIdSchema,
  toSocketErrorResponse,
} from '../utils/validation.js';
import { PresenceTracker } from './presence.js';
import { SocketRateLimiter } from './rateLimit.js';

const messageSendSchema = z.object({
  conversationId: objectIdSchema,
  clientId: z.string().trim().min(1, 'clientId is required').max(64),
  content: z
    .string()
    .trim()
    .min(1, 'Message content cannot be empty')
    .max(MAX_MESSAGE_LENGTH, 'Message content is too long'),
});

const messageDeliveredSchema = z.object({
  conversationId: objectIdSchema,
  messageIds: z.array(objectIdSchema).min(1).max(100),
});

const messageReadSchema = z.object({
  conversationId: objectIdSchema,
  upToMessageId: objectIdSchema,
});

const typingSchema = z.object({
  conversationId: objectIdSchema,
});

const messagesSyncSchema = z
  .object({
    after: objectIdSchema.optional(),
    afterTimestamp: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .superRefine((data, ctx) => {
    if (data.after && data.afterTimestamp) {
      ctx.addIssue({
        code: 'custom',
        path: ['afterTimestamp'],
        message: 'after and afterTimestamp are mutually exclusive',
      });
    }
  });

function sendAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

/**
 * Wrap a Socket.IO event handler with rate limiting, Zod validation, and uniform error acks.
 */
function withSocketHandler(socket, eventName, rateLimiter, schema, handler) {
  return async (rawPayload, ack) => {
    try {
      rateLimiter.consume(socket.id, eventName);

      const parsed = schema.safeParse(rawPayload ?? {});
      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => ({
          field: issue.path.length > 0 ? issue.path.join('.') : 'payload',
          message: issue.message,
        }));
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid socket payload', details);
      }

      const data = await handler(parsed.data);
      sendAck(ack, { ok: true, data });
    } catch (err) {
      sendAck(ack, toSocketErrorResponse(err));
    }
  };
}

/**
 * Initialize Socket.IO on an HTTP server with JWT auth, presence, typing,
 * per-socket rate limiting, persistence-before-emit, receipts, and missed-message sync.
 */
export function initSocketServer(httpServer, env, deps) {
  const UserModel = deps.UserModel ?? User;
  const presence = deps.presence ?? new PresenceTracker();
  const socketRateLimiter = new SocketRateLimiter(deps.socketRateLimits);
  const { conversationService, messageService, realtime } = deps;

  const io = new Server(httpServer, {
    cors: createCorsOptions(env.allowedOrigins),
  });

  if (realtime) {
    realtime.emitToUser = (userId, event, payload) => {
      io.to(`user:${String(userId)}`).emit(event, payload);
    };
  }

  // Authenticate every socket handshake via Bearer access JWT in auth.token.
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !token.trim()) {
        throw new AppError(401, 'UNAUTHORIZED', 'Missing access token');
      }

      const payload = verifyAccessToken(token.trim(), env);
      const user = await UserModel.findById(payload.sub);
      if (!user) {
        throw new AppError(401, 'UNAUTHORIZED', 'User no longer exists');
      }

      socket.data.userId = String(user._id ?? user.id);
      socket.data.username = user.username;
      next();
    } catch (err) {
      const authError = new Error('UNAUTHORIZED');
      authError.data = {
        code: 'UNAUTHORIZED',
        message: err instanceof AppError ? err.message : 'Invalid or expired token',
      };
      next(authError);
    }
  });

  /** @type {Map<string, number>} */
  const presenceEpoch = new Map();

  async function broadcastPresence(userId, isOnline, lastSeen, epoch) {
    try {
      const partnerIds = await conversationService.getPartnerIds(userId);
      // Abort if presence state or epoch changed while awaiting partner lookup.
      if (
        presenceEpoch.get(userId) !== epoch ||
        presence.isOnline(userId) !== isOnline
      ) {
        return;
      }

      const payload = {
        userId,
        isOnline,
        lastSeen: lastSeen instanceof Date ? lastSeen.toISOString() : lastSeen,
      };
      for (const partnerId of partnerIds) {
        io.to(`user:${partnerId}`).emit('presence:update', payload);
      }
    } catch (err) {
      if (env.nodeEnv !== 'test') {
        console.error('Failed to broadcast presence update:', err);
      }
    } finally {
      if (
        !isOnline &&
        presenceEpoch.get(userId) === epoch &&
        !presence.isOnline(userId)
      ) {
        presenceEpoch.delete(userId);
      }
    }
  }

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
    const userRoom = `user:${userId}`;
    socket.join(userRoom);

    const becameOnline = presence.addSocket(userId, socket.id);
    const onlineEpoch = becameOnline
      ? (presenceEpoch.get(userId) ?? 0) + 1
      : null;
    if (becameOnline) {
      presenceEpoch.set(userId, onlineEpoch);
    }

    socket.on(
      'message:send',
      withSocketHandler(
        socket,
        'message:send',
        socketRateLimiter,
        messageSendSchema,
        async (payload) => {
          const result = await messageService.sendMessage({
            senderId: userId,
            conversationId: payload.conversationId,
            clientId: payload.clientId,
            content: payload.content,
          });

          // Emit only after MongoDB save succeeds; skip duplicate broadcasts on idempotent retries.
          if (result.created) {
            io.to(`user:${result.recipientId}`).emit('message:new', {
              message: result.message,
            });
            socket.to(userRoom).emit('message:new', {
              message: result.message,
            });
          }

          return { message: result.message };
        },
      ),
    );

    socket.on(
      'message:delivered',
      withSocketHandler(
        socket,
        'message:delivered',
        socketRateLimiter,
        messageDeliveredSchema,
        async (payload) => {
          const result = await messageService.markDelivered({
            userId,
            conversationId: payload.conversationId,
            messageIds: payload.messageIds,
          });

          if (result.updatedCount > 0) {
            io.to(`user:${result.recipientId}`).emit('message:status', {
              conversationId: payload.conversationId,
              messageIds: result.updatedIds,
              upToMessageId: null,
              status: 'delivered',
              byUserId: userId,
              at: result.deliveredAt,
            });
          }

          return {
            updatedCount: result.updatedCount,
            deliveredAt: result.deliveredAt,
          };
        },
      ),
    );

    socket.on(
      'message:read',
      withSocketHandler(
        socket,
        'message:read',
        socketRateLimiter,
        messageReadSchema,
        async (payload) => {
          const result = await messageService.markRead({
            userId,
            conversationId: payload.conversationId,
            upToMessageId: payload.upToMessageId,
          });

          if (result.updatedCount > 0) {
            const statusPayload = {
              conversationId: payload.conversationId,
              messageIds: result.updatedIds,
              upToMessageId: result.upToMessageId,
              status: 'read',
              byUserId: userId,
              at: result.readAt,
            };
            io.to(`user:${result.recipientId}`).emit('message:status', statusPayload);
            socket.to(userRoom).emit('message:status', statusPayload);
          }

          return {
            updatedCount: result.updatedCount,
            readAt: result.readAt,
          };
        },
      ),
    );

    socket.on(
      'messages:sync',
      withSocketHandler(
        socket,
        'messages:sync',
        socketRateLimiter,
        messagesSyncSchema,
        async (payload) => {
          return messageService.syncMissedMessages({
            userId,
            after: payload.after,
            afterTimestamp: payload.afterTimestamp,
            limit: payload.limit,
          });
        },
      ),
    );

    const handleTyping = (eventName, isTyping) =>
      withSocketHandler(
        socket,
        eventName,
        socketRateLimiter,
        typingSchema,
        async (payload) => {
          const { recipientId } = await conversationService.getConversationAndPartner(
            payload.conversationId,
            userId,
          );
          io.to(`user:${recipientId}`).emit('typing:update', {
            conversationId: payload.conversationId,
            userId,
            isTyping,
          });
          return {};
        },
      );

    socket.on('typing:start', handleTyping('typing:start', true));
    socket.on('typing:stop', handleTyping('typing:stop', false));

    socket.on('disconnect', async () => {
      socketRateLimiter.clearSocket(socket.id);
      const becameOffline = presence.removeSocket(userId, socket.id);
      if (becameOffline) {
        const offlineEpoch = (presenceEpoch.get(userId) ?? 0) + 1;
        presenceEpoch.set(userId, offlineEpoch);
        const lastSeen = new Date();
        try {
          await UserModel.findByIdAndUpdate(userId, { $set: { lastSeen } });
        } catch (err) {
          if (env.nodeEnv !== 'test') {
            console.error('Failed to update lastSeen on disconnect:', err);
          }
        }
        await broadcastPresence(userId, false, lastSeen, offlineEpoch);
      }
    });

    // Trigger online broadcast only after all listeners (including disconnect) are attached.
    if (becameOnline) {
      void broadcastPresence(userId, true, new Date(), onlineEpoch);
    }
  });

  return { io, presence };
}
