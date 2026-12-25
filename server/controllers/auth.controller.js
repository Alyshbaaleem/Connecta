import { toSafeUser } from '../models/User.js';
import {
  getClearRefreshCookieOptions,
  getRefreshCookieOptions,
  parseCookies,
  REFRESH_COOKIE_NAME,
} from '../utils/cookies.js';

/**
 * Create Express controllers for auth routes.
 * @param {ReturnType<import('../services/auth.service.js').createAuthService>} authService
 * @param {ReturnType<import('../config/env.js').loadEnv>} env
 */
export function createAuthController(authService, env) {
  return {
    async signup(req, res) {
      const result = await authService.signup(req.validated.body, env);
      res.cookie(
        REFRESH_COOKIE_NAME,
        result.refreshToken,
        getRefreshCookieOptions(env, result.refreshMaxAgeMs),
      );
      return res.status(201).json({
        ok: true,
        data: {
          accessToken: result.accessToken,
          user: result.user,
        },
      });
    },

    async login(req, res) {
      const result = await authService.login(req.validated.body, env);
      res.cookie(
        REFRESH_COOKIE_NAME,
        result.refreshToken,
        getRefreshCookieOptions(env, result.refreshMaxAgeMs),
      );
      return res.status(200).json({
        ok: true,
        data: {
          accessToken: result.accessToken,
          user: result.user,
        },
      });
    },

    async refresh(req, res) {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[REFRESH_COOKIE_NAME];

      try {
        const result = await authService.refresh(rawToken, env);
        res.cookie(
          REFRESH_COOKIE_NAME,
          result.refreshToken,
          getRefreshCookieOptions(env, result.refreshMaxAgeMs),
        );
        return res.status(200).json({
          ok: true,
          data: {
            accessToken: result.accessToken,
          },
        });
      } catch (err) {
        res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions(env));
        throw err;
      }
    },

    async logout(req, res) {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[REFRESH_COOKIE_NAME];

      const result = await authService.logout(rawToken);
      res.clearCookie(REFRESH_COOKIE_NAME, getClearRefreshCookieOptions(env));
      return res.status(200).json({
        ok: true,
        data: result,
      });
    },

    async me(req, res) {
      return res.status(200).json({
        ok: true,
        data: {
          user: toSafeUser(req.user),
        },
      });
    },
  };
}
