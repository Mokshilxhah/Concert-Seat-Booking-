import type { NextFunction, Request, Response } from "express";
import { getRedis } from "../cache/redis.js";
import { env } from "../config/env.js";

export interface RateLimitOptions {
  scope: string;
  windowSec?: number;
  maxRequests?: number;
  keyGenerator?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimitOptions) {
  const windowSec = options.windowSec ?? env.RATE_LIMIT_WINDOW_SEC;
  const maxRequests = options.maxRequests ?? env.RATE_LIMIT_MAX_REQUESTS;

  return async function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const redis = getRedis();
      const rawKey = options.keyGenerator
        ? options.keyGenerator(req)
        : req.ip || req.socket.remoteAddress || "unknown";

      const bucket = Math.floor(Date.now() / (windowSec * 1000));
      const redisKey = `rl:${options.scope}:${rawKey}:${bucket}`;

      const count = await redis.incr(redisKey);
      if (count === 1) {
        await redis.expire(redisKey, windowSec + 1);
      }

      const remaining = Math.max(0, maxRequests - count);
      res.setHeader("X-RateLimit-Limit", String(maxRequests));
      res.setHeader("X-RateLimit-Remaining", String(remaining));

      if (count > maxRequests) {
        res.setHeader("Retry-After", String(windowSec));
        res.status(429).json({
          error: "Too many requests. Please slow down.",
          retryAfterSec: windowSec,
        });
        return;
      }

      next();
    } catch {
      // Fail open if cache encounters a transient error so core booking isn't bricked
      next();
    }
  };
}
