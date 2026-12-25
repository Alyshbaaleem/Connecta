/**
 * Create Express controllers for conversation message REST routes.
 * @param {ReturnType<import('../services/message.service.js').createMessageService>} messageService
 * @param {{ emitToUser?: (userId: string, event: string, payload: any) => void }} [realtime]
 */
export function createMessageController(messageService, realtime = {}) {
  const emitToUser = realtime.emitToUser ?? (() => {});

  return {
    async list(req, res) {
      const { conversationId } = req.validated.params;
      const { before, after, limit } = req.validated.query;
      const userId = String(req.user._id ?? req.user.id);

      const result = await messageService.listMessages({
        userId,
        conversationId,
        before,
        after,
        limit,
      });

      return res.status(200).json({
        ok: true,
        data: result,
      });
    },

    async send(req, res) {
      const { conversationId } = req.validated.params;
      const { clientId, content } = req.validated.body;
      const senderId = String(req.user._id ?? req.user.id);

      const result = await messageService.sendMessage({
        senderId,
        conversationId,
        clientId,
        content,
      });

      if (result.created) {
        emitToUser(result.recipientId, 'message:new', { message: result.message });
        emitToUser(senderId, 'message:new', { message: result.message });
      }

      return res.status(result.created ? 201 : 200).json({
        ok: true,
        data: { message: result.message },
      });
    },

    async markRead(req, res) {
      const { conversationId } = req.validated.params;
      const { upToMessageId } = req.validated.body;
      const userId = String(req.user._id ?? req.user.id);

      const result = await messageService.markRead({
        userId,
        conversationId,
        upToMessageId,
      });

      if (result.updatedCount > 0) {
        const statusPayload = {
          conversationId,
          messageIds: result.updatedIds,
          upToMessageId: result.upToMessageId,
          status: 'read',
          byUserId: userId,
          at: result.readAt,
        };
        emitToUser(result.recipientId, 'message:status', statusPayload);
        emitToUser(userId, 'message:status', statusPayload);
      }

      return res.status(200).json({
        ok: true,
        data: {
          updatedCount: result.updatedCount,
          readAt: result.readAt,
        },
      });
    },
  };
}
