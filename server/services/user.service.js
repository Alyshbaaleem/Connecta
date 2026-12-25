import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex } from '../utils/validation.js';

/**
 * Project a User document to the public user shape in API_CONTRACT.md.
 * Never exposes email or passwordHash.
 * @param {any} user
 * @param {boolean} [isOnline]
 */
export function toPublicUser(user, isOnline = false) {
  return {
    id: String(user._id ?? user.id),
    name: user.name,
    username: user.username,
    isOnline: Boolean(isOnline),
    lastSeen:
      user.lastSeen instanceof Date ? user.lastSeen.toISOString() : user.lastSeen,
  };
}

/**
 * Create user lookup and search service.
 * @param {{ UserModel?: typeof User, isOnline?: (userId: string) => boolean }} [deps]
 */
export function createUserService(deps = {}) {
  const UserModel = deps.UserModel ?? User;
  const isOnline = deps.isOnline ?? (() => false);

  return {
    async searchUsers({ currentUserId, q, limit = 10 }) {
      const escaped = escapeRegex(q);
      const prefixRegex = new RegExp(`^${escaped}`, 'i');
      const nameRegex = new RegExp(escaped, 'i');

      const users = await UserModel.find({
        _id: { $ne: currentUserId },
        $or: [{ username: prefixRegex }, { name: nameRegex }],
      })
        .sort({ username: 1 })
        .limit(limit);

      return users.map((u) => toPublicUser(u, isOnline(String(u._id ?? u.id))));
    },

    async getUserById(userId) {
      const user = await UserModel.findById(userId);
      if (!user) {
        throw new AppError(404, 'NOT_FOUND', 'User not found');
      }
      return toPublicUser(user, isOnline(String(user._id ?? user.id)));
    },
  };
}
