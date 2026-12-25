import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  FRONTEND_URL: z.string().default("http://localhost:3000"),

  STORAGE_MODE: z.enum(["auto", "postgres", "embedded"]).default("auto"),
  DATABASE_URL: z.string().optional().default(""),
  REDIS_URL: z.string().optional().default(""),

  JWT_SECRET: z
    .string()
    .min(16)
    .default("dev-jwt-secret-change-in-production"),

  GOOGLE_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
  GOOGLE_REDIRECT_URI: z
    .string()
    .default("http://localhost:4000/api/auth/google/callback"),

  HOLD_DURATION_SECONDS: z.coerce.number().int().min(10).max(1800).default(240),
  CONFIRMING_GRACE_SECONDS: z.coerce.number().int().min(10).max(300).default(60),
  WAITING_ROOM_ADMIT_PER_SEC: z.coerce.number().int().min(1).max(10000).default(50),
  WAITING_ROOM_SECRET: z
    .string()
    .min(16)
    .default("dev-waiting-room-secret-change-in-production"),
  RAZORPAY_WEBHOOK_SECRET: z
    .string()
    .min(8)
    .default("dev-razorpay-webhook-secret"),

  RATE_LIMIT_WINDOW_SEC: z.coerce.number().int().min(1).max(3600).default(10),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(5).max(10000).default(120),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.format());
  process.exit(1);
}

export const env = parsed.data;
