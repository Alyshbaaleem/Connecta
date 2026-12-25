import { z } from 'zod';

const durationPattern = /^\d+(ms|s|m|h|d)$/;

function parseAllowedOrigins(raw) {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
    CLIENT_ORIGIN: z
      .string()
      .trim()
      .min(1, 'CLIENT_ORIGIN is required')
      .default('http://localhost:3000'),
    MONGODB_URI: z.string().trim().min(1, 'MONGODB_URI is required'),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .trim()
      .regex(durationPattern, 'JWT_ACCESS_EXPIRES_IN must be a duration like 15m')
      .default('15m'),
    JWT_REFRESH_EXPIRES_IN: z
      .string()
      .trim()
      .regex(durationPattern, 'JWT_REFRESH_EXPIRES_IN must be a duration like 7d')
      .default('7d'),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  })
  .superRefine((data, ctx) => {
    const origins = parseAllowedOrigins(data.CLIENT_ORIGIN);
    if (origins.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLIENT_ORIGIN'],
        message: 'CLIENT_ORIGIN must contain at least one valid origin',
      });
    }
    for (const origin of origins) {
      if (origin === '*') {
        ctx.addIssue({
          code: 'custom',
          path: ['CLIENT_ORIGIN'],
          message: 'CLIENT_ORIGIN cannot contain "*" when credentials are enabled',
        });
        continue;
      }
      try {
        const parsedUrl = new URL(origin);
        if (
          (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
          parsedUrl.origin !== origin
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['CLIENT_ORIGIN'],
            message: `Invalid CORS origin "${origin}" (expected scheme://host[:port] with no trailing slash)`,
          });
        }
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['CLIENT_ORIGIN'],
          message: `Invalid CORS origin "${origin}"`,
        });
      }
    }
    if (data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }
    if (data.NODE_ENV !== 'test' && data.BCRYPT_ROUNDS < 10) {
      ctx.addIssue({
        code: 'custom',
        path: ['BCRYPT_ROUNDS'],
        message: 'BCRYPT_ROUNDS must be at least 10 outside test environments',
      });
    }
  });

/**
 * Parse and validate runtime environment configuration.
 * @param {Record<string, string | undefined>} source
 */
export function loadEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const parsed = result.data;
  const allowedOrigins = Object.freeze(parseAllowedOrigins(parsed.CLIENT_ORIGIN));
  const trustProxy = parsed.TRUST_PROXY ?? (parsed.NODE_ENV === 'production' ? 1 : 0);

  return Object.freeze({
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    trustProxy,
    allowedOrigins,
    clientOrigin: allowedOrigins[0],
    mongodbUri: parsed.MONGODB_URI,
    jwtAccessSecret: parsed.JWT_ACCESS_SECRET,
    jwtRefreshSecret: parsed.JWT_REFRESH_SECRET,
    jwtAccessExpiresIn: parsed.JWT_ACCESS_EXPIRES_IN,
    jwtRefreshExpiresIn: parsed.JWT_REFRESH_EXPIRES_IN,
    bcryptRounds: parsed.BCRYPT_ROUNDS,
  });
}
