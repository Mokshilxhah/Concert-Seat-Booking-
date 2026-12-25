import type { NextFunction, Request, Response } from "express";
import { verifyJwt, type AuthUserDto } from "../services/authService.js";
import { query } from "../db/client.js";
import { getRedis } from "../cache/redis.js";

export interface AuthenticatedRequest extends Request {
  user?: AuthUserDto;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.header("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const token = authHeader.slice(7).trim();
  const user = verifyJwt(token);
  if (!user) {
    res.status(401).json({ error: "Invalid or expired session token" });
    return;
  }

  try {
    const redis = getRedis();
    const cacheKey = `user_exists:${user.id}`;
    const cached = await redis.get(cacheKey);
    if (!cached) {
      const dbUser = await query<{ id: string }>(
        "SELECT id FROM users WHERE id = $1",
        [user.id]
      );
      if (dbUser.rowCount === 0) {
        res.status(401).json({ error: "Session expired. Please sign in again." });
        return;
      }
      await redis.set(cacheKey, "1", "EX", 60);
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}
