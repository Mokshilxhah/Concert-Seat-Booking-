import { Router } from "express";
import { isPostgresMode, query } from "../db/client.js";
import { getRedis, isRealRedisMode } from "../cache/redis.js";

export const healthRouter = Router();

healthRouter.get("/", async (_req, res) => {
  try {
    await query("SELECT 1");
    await getRedis().ping();
    res.json({
      status: "ok",
      database: isPostgresMode() ? "postgres" : "pglite-embedded",
      redis: isRealRedisMode() ? "redis" : "redis-mock",
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({
      status: "degraded",
      error: (err as Error).message,
    });
  }
});
