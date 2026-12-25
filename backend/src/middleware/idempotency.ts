import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { getRedis } from "../cache/redis.js";
import { query } from "../db/client.js";
import type { AuthenticatedRequest } from "./auth.js";

function computeRequestHash(req: Request): string {
  const payload = JSON.stringify({
    method: req.method,
    path: req.baseUrl + req.path,
    body: req.body ?? null,
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

export function idempotencyMiddleware(scope: string) {
  return async function handleIdempotency(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const key = req.header("idempotency-key")?.trim();
    if (!key) {
      next();
      return;
    }

    if (key.length > 128) {
      res.status(400).json({ error: "Idempotency-Key exceeds 128 characters" });
      return;
    }

    const userId = req.user?.id || req.ip || "anonymous";
    const requestHash = computeRequestHash(req);
    const redis = getRedis();
    const lockKey = `idem_lock:${scope}:${userId}:${key}`;

    // Acquire short in-flight lock so simultaneous double-clicks serialize cleanly
    let acquired = await redis.set(lockKey, "1", "EX", 15, "NX");
    if (!acquired) {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 40));
        const existing = await query<{
          request_hash: string;
          status_code: number;
          response_body: unknown;
        }>(
          `SELECT request_hash, status_code, response_body
           FROM idempotency_keys
           WHERE scope = $1 AND key = $2 AND user_id = $3`,
          [scope, key, userId]
        );
        if (existing.rows[0]) {
          const rec = existing.rows[0];
          if (rec.request_hash !== requestHash) {
            res.status(422).json({
              error: "Idempotency-Key reused with different request payload",
            });
            return;
          }
          res.setHeader("X-Idempotent-Replay", "true");
          res.status(rec.status_code).json(rec.response_body);
          return;
        }
      }

      acquired = await redis.set(lockKey, "1", "EX", 15, "NX");
      if (!acquired) {
        res.status(409).json({
          error: "Duplicate request is currently in progress. Please retry.",
        });
        return;
      }
    }

    try {
      const existing = await query<{
        request_hash: string;
        status_code: number;
        response_body: unknown;
      }>(
        `SELECT request_hash, status_code, response_body
         FROM idempotency_keys
         WHERE scope = $1 AND key = $2 AND user_id = $3`,
        [scope, key, userId]
      );

      if (existing.rows[0]) {
        const rec = existing.rows[0];
        if (rec.request_hash !== requestHash) {
          res.status(422).json({
            error: "Idempotency-Key reused with different request payload",
          });
          return;
        }
        res.setHeader("X-Idempotent-Replay", "true");
        res.status(rec.status_code).json(rec.response_body);
        return;
      }

      const originalJson = res.json.bind(res);
      let persisted = false;

      res.json = ((body: unknown) => {
        const statusCode = res.statusCode || 200;
        if (!persisted && statusCode < 500) {
          persisted = true;
          query(
            `INSERT INTO idempotency_keys (scope, key, user_id, request_hash, status_code, response_body)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb)
             ON CONFLICT (scope, key, user_id) DO NOTHING`,
            [scope, key, userId, requestHash, statusCode, JSON.stringify(body)]
          )
            .catch(() => {})
            .finally(() => {
              redis.del(lockKey).catch(() => {});
            });
        } else {
          redis.del(lockKey).catch(() => {});
        }
        return originalJson(body);
      }) as Response["json"];

      res.on("close", () => {
        if (!persisted) {
          redis.del(lockKey).catch(() => {});
        }
      });

      next();
    } catch (err) {
      await redis.del(lockKey).catch(() => {});
      next(err);
    }
  };
}
