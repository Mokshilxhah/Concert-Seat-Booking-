import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { env } from "./config/env.js";
import { createRateLimiter } from "./middleware/rateLimiter.js";
import { healthRouter } from "./routes/health.js";
import { authRouter } from "./routes/auth.js";
import { queueRouter } from "./routes/queue.js";
import { showsRouter } from "./routes/shows.js";
import { holdsRouter } from "./routes/holds.js";
import { paymentsRouter } from "./routes/payments.js";
import { bookingsRouter } from "./routes/bookings.js";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
      credentials: true,
    })
  );
  app.use(
    express.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString("utf8");
      },
    })
  );

  // Global traffic-spike rate limit
  app.use(
    "/api",
    createRateLimiter({
      scope: "global",
      windowSec: env.RATE_LIMIT_WINDOW_SEC,
      maxRequests: env.RATE_LIMIT_MAX_REQUESTS,
    })
  );

  app.use("/health", healthRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/queue", queueRouter);
  app.use("/api/shows", showsRouter);
  app.use("/api/holds", holdsRouter);
  app.use("/api/payments", paymentsRouter);
  app.use("/api/bookings", bookingsRouter);

  // Global error handler
  app.use(
    (err: Error, _req: Request, res: Response, _next: NextFunction) => {
      console.error("[API Error]", err);
      res.status(500).json({ error: "Internal server error" });
    }
  );

  return app;
}
