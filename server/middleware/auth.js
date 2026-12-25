import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';

/**
 * Create Bearer JWT authentication middleware.
 * Verifies the access token and ensures the user still exists.
 * @param {ReturnType<import('../config/env.js').loadEnv>} env
 * @param {{ UserModel?: typeof User }} [deps]
 */
export function createRequireAuth(env, deps = {}) {
  const UserModel = deps.UserModel ?? User;

  return async (req, _res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing access token'));
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing access token'));
    }

    const payload = verifyAccessToken(token, env);
    const user = await UserModel.findById(payload.sub);
    if (!user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'User no longer exists'));
    }

    req.user = user;
    next();
  };
}
