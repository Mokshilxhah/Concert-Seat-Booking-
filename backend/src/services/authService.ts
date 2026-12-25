import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { query } from "../db/client.js";
import { getRedis } from "../cache/redis.js";

export interface AuthUserDto {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
}

export class AuthError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(
    env.GOOGLE_CLIENT_ID.trim() && env.GOOGLE_CLIENT_SECRET.trim()
  );
}

export function issueJwt(user: AuthUserDto): string {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl ?? null,
    },
    env.JWT_SECRET,
    { expiresIn: "7d" }
  );
}

export function verifyJwt(token: string): AuthUserDto | null {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as {
      sub: string;
      email: string;
      name: string;
      avatarUrl?: string | null;
    };
    return {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      avatarUrl: decoded.avatarUrl ?? null,
    };
  } catch {
    return null;
  }
}

export async function createGoogleAuthUrl(concertSlug?: string): Promise<string> {
  if (!isGoogleOAuthConfigured()) {
    throw new AuthError(503, "Google OAuth is not configured");
  }

  const state = crypto.randomBytes(24).toString("base64url");
  const redis = getRedis();
  await redis.set(
    `oauth_state:${state}`,
    JSON.stringify({ concertSlug: concertSlug || "" }),
    "EX",
    600
  );

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    access_type: "online",
    prompt: "select_account",
    state,
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function consumeOAuthState(
  state: string
): Promise<{ concertSlug?: string } | null> {
  if (!state) return null;
  const redis = getRedis();
  const key = `oauth_state:${state}`;
  const raw = await redis.get(key);
  if (!raw) return null;
  await redis.del(key);
  try {
    return JSON.parse(raw) as { concertSlug?: string };
  } catch {
    return {};
  }
}

export async function upsertGoogleUser(profile: {
  googleId: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
}): Promise<{ user: AuthUserDto; token: string }> {
  const email = profile.email.trim().toLowerCase();
  const name = profile.name.trim() || email.split("@")[0];
  const avatarUrl = profile.avatarUrl || null;
  const userId = crypto.randomUUID();

  await query(
    `INSERT INTO users (id, name, email, google_id, avatar_url, is_verified)
     VALUES ($1, $2, $3, $4, $5, TRUE)
     ON CONFLICT (email) DO UPDATE SET
       name = EXCLUDED.name,
       google_id = COALESCE(users.google_id, EXCLUDED.google_id),
       avatar_url = COALESCE(EXCLUDED.avatar_url, users.avatar_url),
       is_verified = TRUE,
       updated_at = NOW()`,
    [userId, name, email, profile.googleId, avatarUrl]
  );

  const res = await query<{
    id: string;
    name: string;
    email: string;
    avatar_url: string | null;
  }>(
    "SELECT id, name, email, avatar_url FROM users WHERE email = $1",
    [email]
  );

  const row = res.rows[0];
  const user: AuthUserDto = {
    id: row.id,
    name: row.name,
    email: row.email,
    avatarUrl: row.avatar_url,
  };

  return { user, token: issueJwt(user) };
}

export async function exchangeGoogleCodeForUser(code: string): Promise<{
  user: AuthUserDto;
  token: string;
}> {
  if (!isGoogleOAuthConfigured()) {
    throw new AuthError(503, "Google OAuth is not configured");
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      grant_type: "authorization_code",
    }).toString(),
  });

  if (!tokenRes.ok) {
    throw new AuthError(401, "Failed to exchange Google authorization code");
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    throw new AuthError(401, "Missing Google access token");
  }

  const userInfoRes = await fetch(
    "https://www.googleapis.com/oauth2/v3/userinfo",
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    }
  );

  if (!userInfoRes.ok) {
    throw new AuthError(401, "Failed to fetch Google user profile");
  }

  const googleProfile = (await userInfoRes.json()) as {
    sub: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };

  if (!googleProfile.email || !googleProfile.sub) {
    throw new AuthError(400, "Google account email not available");
  }

  return upsertGoogleUser({
    googleId: googleProfile.sub,
    email: googleProfile.email,
    name: googleProfile.name || googleProfile.email.split("@")[0],
    avatarUrl: googleProfile.picture || null,
  });
}
