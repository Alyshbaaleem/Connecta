import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { MAX_MESSAGE_LENGTH, objectIdSchema } from '../utils/validation.js';

const listConversationsQuerySchema = z.object({
  before: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const createConversationBodySchema = z.object({
  participantId: objectIdSchema,
});

const conversationIdParamsSchema = z.object({
  conversationId: objectIdSchema,
});

const listMessagesQuerySchema = z
  .object({
    before: objectIdSchema.optional(),
    after: objectIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .superRefine((data, ctx) => {
    if (data.before && data.after) {
      ctx.addIssue({
        code: 'custom',
        path: ['after'],
        message: 'before and after query parameters are mutually exclusive',
      });
    }
  });

const sendMessageBodySchema = z.object({
  clientId: z.string().trim().min(1, 'clientId is required').max(64),
  content: z
    .string()
    .trim()
    .min(1, 'Message content cannot be empty')
    .max(MAX_MESSAGE_LENGTH, 'Message content is too long'),
});

const markReadBodySchema = z.object({
  upToMessageId: objectIdSchema,
});

/**
 * Create the /api/v1/conversations router (including message sub-routes).
 */
export function createConversationRouter({
  conversationController,
  messageController,
  requireAuth,
  messageRateLimiter,
}) {
  const router = Router();

  router.use(requireAuth);

  router.get(
    '/',
    validate({ query: listConversationsQuerySchema }),
    conversationController.list,
  );
  router.post(
    '/',
    validate({ body: createConversationBodySchema }),
    conversationController.findOrCreate,
  );
  router.get(
    '/:conversationId',
    validate({ params: conversationIdParamsSchema }),
    conversationController.getById,
  );

  router.get(
    '/:conversationId/messages',
    validate({
      params: conversationIdParamsSchema,
      query: listMessagesQuerySchema,
    }),
    messageController.list,
  );
  router.post(
    '/:conversationId/messages',
    messageRateLimiter,
    validate({
      params: conversationIdParamsSchema,
      body: sendMessageBodySchema,
    }),
    messageController.send,
  );
  router.patch(
    '/:conversationId/read',
    validate({
      params: conversationIdParamsSchema,
      body: markReadBodySchema,
    }),
    messageController.markRead,
  );

  return router;
}
