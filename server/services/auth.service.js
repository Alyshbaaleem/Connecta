import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { RefreshToken } from '../models/RefreshToken.js';
import { toSafeUser, User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import {
  hashToken,
  parseDurationMs,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../utils/tokens.js';

// Precomputed valid bcrypt hash used to equalize login timing when a user is not found.
const DUMMY_PASSWORD_HASH =
  '$2b$10$CwTycUXWue0Thq9StjUM0uJ8zB8G2d6x6G1k5S6t9x1W7z5J5m5K2';

/**
 * Create the auth service with optional model injection for testing.
 * @param {{ UserModel?: typeof User, RefreshTokenModel?: typeof RefreshToken }} [deps]
 */
export function createAuthService(deps = {}) {
  const UserModel = deps.UserModel ?? User;
  const RefreshTokenModel = deps.RefreshTokenModel ?? RefreshToken;

  async function issueSessionTokens(user, env, familyId = crypto.randomUUID()) {
    const refreshMaxAgeMs = parseDurationMs(env.jwtRefreshExpiresIn);
    const jti = crypto.randomUUID();
    const accessToken = signAccessToken(user, env);
    const refreshToken = signRefreshToken(
      { userId: user._id ?? user.id, familyId, jti },
      env,
    );
    const tokenHash = hashToken(refreshToken);

    await RefreshTokenModel.create({
      userId: user._id ?? user.id,
      tokenHash,
      familyId,
      expiresAt: new Date(Date.now() + refreshMaxAgeMs),
    });

    return { accessToken, refreshToken, refreshMaxAgeMs, tokenHash };
  }

  return {
    async signup({ name, username, email, password }, env) {
      const existing = await UserModel.findOne({
        $or: [{ username }, { email }],
      });
      if (existing) {
        const conflictField =
          existing.username === username ? 'Username' : 'Email';
        throw new AppError(409, 'CONFLICT', `${conflictField} is already in use`);
      }

      const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
      const user = await UserModel.create({
        name,
        username,
        email,
        passwordHash,
        lastSeen: new Date(),
      });

      const tokens = await issueSessionTokens(user, env);
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        refreshMaxAgeMs: tokens.refreshMaxAgeMs,
        user: toSafeUser(user),
      };
    },

    async login({ identifier, password }, env) {
      const user = await UserModel.findOne({
        $or: [{ username: identifier }, { email: identifier }],
      }).select('+passwordHash');

      const hashToCheck = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
      const passwordValid = await bcrypt.compare(password, hashToCheck);

      if (!user || !passwordValid) {
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid credentials');
      }

      user.lastSeen = new Date();
      await user.save();

      const tokens = await issueSessionTokens(user, env);
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        refreshMaxAgeMs: tokens.refreshMaxAgeMs,
        user: toSafeUser(user),
      };
    },

    async refresh(rawRefreshToken, env) {
      if (!rawRefreshToken) {
        throw new AppError(401, 'UNAUTHORIZED', 'Missing refresh token');
      }

      const payload = verifyRefreshToken(rawRefreshToken, env);
      const tokenHash = hashToken(rawRefreshToken);

      const refreshMaxAgeMs = parseDurationMs(env.jwtRefreshExpiresIn);
      const nextJti = crypto.randomUUID();
      const nextRefreshToken = signRefreshToken(
        { userId: payload.sub, familyId: payload.familyId, jti: nextJti },
        env,
      );
      const nextTokenHash = hashToken(nextRefreshToken);
      const now = new Date();

      // Atomically mark the presented token as rotated so concurrent replays fail.
      const rotated = await RefreshTokenModel.findOneAndUpdate(
        {
          tokenHash,
          revokedAt: null,
          expiresAt: { $gt: now },
        },
        {
          $set: {
            revokedAt: now,
            replacedByHash: nextTokenHash,
          },
        },
      );

      if (!rotated) {
        const reused = await RefreshTokenModel.findOne({ tokenHash });
        if (reused) {
          // Reuse of a rotated/revoked token indicates potential theft; revoke entire family.
          await RefreshTokenModel.updateMany(
            { familyId: reused.familyId, revokedAt: null },
            { $set: { revokedAt: now } },
          );
        }
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired refresh token');
      }

      const user = await UserModel.findById(payload.sub);
      if (!user) {
        await RefreshTokenModel.updateMany(
          { familyId: rotated.familyId, revokedAt: null },
          { $set: { revokedAt: now } },
        );
        throw new AppError(401, 'UNAUTHORIZED', 'User no longer exists');
      }

      await RefreshTokenModel.create({
        userId: user._id ?? user.id,
        tokenHash: nextTokenHash,
        familyId: rotated.familyId,
        expiresAt: new Date(Date.now() + refreshMaxAgeMs),
      });

      const accessToken = signAccessToken(user, env);
      return {
        accessToken,
        refreshToken: nextRefreshToken,
        refreshMaxAgeMs,
      };
    },

    async logout(rawRefreshToken) {
      if (!rawRefreshToken) {
        return { loggedOut: true };
      }

      const tokenHash = hashToken(rawRefreshToken);
      await RefreshTokenModel.findOneAndUpdate(
        { tokenHash, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );

      return { loggedOut: true };
    },
  };
}
