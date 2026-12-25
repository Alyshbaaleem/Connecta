/**
 * Create Express controllers for user lookup and search routes.
 * @param {ReturnType<import('../services/user.service.js').createUserService>} userService
 */
export function createUserController(userService) {
  return {
    async search(req, res) {
      const { q, limit } = req.validated.query;
      const users = await userService.searchUsers({
        currentUserId: String(req.user._id ?? req.user.id),
        q,
        limit,
      });

      return res.status(200).json({
        ok: true,
        data: { users },
      });
    },

    async getById(req, res) {
      const { userId } = req.validated.params;
      const user = await userService.getUserById(userId);

      return res.status(200).json({
        ok: true,
        data: { user },
      });
    },
  };
}
