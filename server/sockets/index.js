import { Server } from 'socket.io';
import { z } from 'zod';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { objectIdSchema, toSocketErrorResponse } from '../utils/validation.js';
import { PresenceTracker } from './presence.js';

const messageSendSchema = z.object({
  conversationId: objectIdSchema,
  clientId: z.string().trim().min(1, 'clientId is required').max(64),
  content: z
    .string()
    .trim()
    .min(1, 'Message content cannot be empty')
    .max(4000, 'Message content is too long'),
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
 * Wrap a Socket.IO event handler with uniform Zod validation and error formatting.
 */
function withSocketValidation(schema, handler) {
  return async (rawPayload, ack) => {
    try {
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
 * message persistence-before-emit, delivery/read receipts, and missed-message sync.
 */
export function initSocketServer(httpServer, env, deps) {
  const UserModel = deps.UserModel ?? User;
  const presence = deps.presence ?? new PresenceTracker();
  const { conversationService, messageService, realtime } = deps;

  const io = new Server(httpServer, {
    cors: {
      origin: env.clientOrigin,
      credentials: true,
    },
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

  async function broadcastPresence(userId, isOnline, lastSeen) {
    try {
      const partnerIds = await conversationService.getPartnerIds(userId);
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
    }
  }

  io.on('connection', async (socket) => {
    const userId = socket.data.userId;
    const userRoom = `user:${userId}`;
    socket.join(userRoom);

    const becameOnline = presence.addSocket(userId, socket.id);
    if (becameOnline) {
      await broadcastPresence(userId, true, new Date());
    }

    socket.on(
      'message:send',
      withSocketValidation(messageSendSchema, async (payload) => {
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
      }),
    );

    socket.on(
      'message:delivered',
      withSocketValidation(messageDeliveredSchema, async (payload) => {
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
      }),
    );

    socket.on(
      'message:read',
      withSocketValidation(messageReadSchema, async (payload) => {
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
      }),
    );

    socket.on(
      'messages:sync',
      withSocketValidation(messagesSyncSchema, async (payload) => {
        return messageService.syncMissedMessages({
          userId,
          after: payload.after,
          afterTimestamp: payload.afterTimestamp,
          limit: payload.limit,
        });
      }),
    );

    const handleTyping = (isTyping) =>
      withSocketValidation(typingSchema, async (payload) => {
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
      });

    socket.on('typing:start', handleTyping(true));
    socket.on('typing:stop', handleTyping(false));

    socket.on('disconnect', async () => {
      const becameOffline = presence.removeSocket(userId, socket.id);
      if (becameOffline) {
        const lastSeen = new Date();
        try {
          await UserModel.findByIdAndUpdate(userId, { $set: { lastSeen } });
        } catch (err) {
          if (env.nodeEnv !== 'test') {
            console.error('Failed to update lastSeen on disconnect:', err);
          }
        }
        await broadcastPresence(userId, false, lastSeen);
      }
    });
  });

  return { io, presence };
}
