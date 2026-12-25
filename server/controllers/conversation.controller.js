/**
 * Create Express controllers for 1-to-1 conversation routes.
 * @param {ReturnType<import('../services/conversation.service.js').createConversationService>} conversationService
 */
export function createConversationController(conversationService) {
  return {
    async list(req, res) {
      const { before, limit } = req.validated.query;
      const result = await conversationService.listConversations({
        currentUserId: String(req.user._id ?? req.user.id),
        before,
        limit,
      });

      return res.status(200).json({
        ok: true,
        data: result,
      });
    },

    async findOrCreate(req, res) {
      const { participantId } = req.validated.body;
      const { conversation, created } = await conversationService.findOrCreate({
        currentUserId: String(req.user._id ?? req.user.id),
        participantId,
      });

      return res.status(created ? 201 : 200).json({
        ok: true,
        data: { conversation },
      });
    },

    async getById(req, res) {
      const { conversationId } = req.validated.params;
      const conversation = await conversationService.getById({
        currentUserId: String(req.user._id ?? req.user.id),
        conversationId,
      });

      return res.status(200).json({
        ok: true,
        data: { conversation },
      });
    },
  };
}
