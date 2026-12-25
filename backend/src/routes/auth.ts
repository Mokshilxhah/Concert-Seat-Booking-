import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import {
  AuthError,
  consumeOAuthState,
  createGoogleAuthUrl,
  exchangeGoogleCodeForUser,
  isGoogleOAuthConfigured,
  upsertGoogleUser,
} from "../services/authService.js";
import {
  requireAuth,
  type AuthenticatedRequest,
} from "../middleware/auth.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";

export const authRouter = Router();

const authLimiter = createRateLimiter({
  scope: "auth",
  windowSec: 60,
  maxRequests: env.NODE_ENV === "test" ? 5000 : 40,
});

authRouter.get("/providers", (_req, res) => {
  res.json({
    googleConfigured: isGoogleOAuthConfigured(),
    demoAllowed: !isGoogleOAuthConfigured() && env.NODE_ENV !== "production",
  });
});

authRouter.get("/google", authLimiter, async (req, res, next) => {
  try {
    const concertSlug =
      typeof req.query.concert === "string" ? req.query.concert : undefined;
    const url = await createGoogleAuthUrl(concertSlug);
    res.redirect(url);
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  }
});

authRouter.get("/google/callback", authLimiter, async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";

  const frontendBase = env.FRONTEND_URL.replace(/\/+$/, "");

  if (!code || !state) {
    res.redirect(`${frontendBase}/?auth_error=missing_oauth_params`);
    return;
  }

  try {
    const stateData = await consumeOAuthState(state);
    if (!stateData) {
      res.redirect(`${frontendBase}/?auth_error=invalid_oauth_state`);
      return;
    }

    const { token } = await exchangeGoogleCodeForUser(code);
    const redirectParams = new URLSearchParams({ auth_token: token });
    if (stateData.concertSlug) {
      redirectParams.set("concert", stateData.concertSlug);
    }
    res.redirect(`${frontendBase}/?${redirectParams.toString()}`);
  } catch {
    res.redirect(`${frontendBase}/?auth_error=google_auth_failed`);
  }
});

// Local/dev Google Sign-In fallback when GOOGLE_CLIENT_ID is not yet configured
const DemoGoogleSchema = z.object({
  email: z.string().email().optional(),
  name: z.string().min(1).max(120).optional(),
});

authRouter.post("/google/demo", authLimiter, async (req, res, next) => {
  try {
    if (isGoogleOAuthConfigured() || env.NODE_ENV === "production") {
      res.status(403).json({
        error: "Demo Google auth is disabled when Google OAuth is active",
      });
      return;
    }

    const parsed = DemoGoogleSchema.safeParse(req.body ?? {});
    const email = parsed.success && parsed.data.email
      ? parsed.data.email
      : "guest.google@ticketpulse.dev";
    const name = parsed.success && parsed.data.name
      ? parsed.data.name
      : "Google User";

    const result = await upsertGoogleUser({
      googleId: `demo-${email.toLowerCase()}`,
      email,
      name,
      avatarUrl: null,
    });

    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});
