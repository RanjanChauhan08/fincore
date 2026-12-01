import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { getRedis } from '../lib/redis.js';
import { logger } from '../lib/logger.js';

/**
 * Fixed-window limiter in Redis, so the limit holds across API instances. If Redis is down the request
 * is allowed and a warning is logged: availability of sign-in is preferred over strict limiting.
 */
export function rateLimit(opts: {
  name: string;
  max: number;
  windowSeconds: number;
  key: (req: Parameters<RequestHandler>[0]) => string;
}): RequestHandler {
  return async (req, res, next) => {
    const key = `rl:${opts.name}:${opts.key(req)}`;
    try {
      const redis = getRedis();
      if (redis.status !== 'ready' && redis.status !== 'connecting' && redis.status !== 'connect') throw new Error(`redis ${redis.status}`);
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, opts.windowSeconds);
      if (count > opts.max) {
        const ttl = await redis.ttl(key);
        res.setHeader('Retry-After', String(Math.max(ttl, 1)));
        return next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait and try again.'));
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message, limiter: opts.name }, 'rate limiter unavailable; allowing request');
    }
    next();
  };
}
