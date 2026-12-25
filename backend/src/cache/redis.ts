import { Redis } from "ioredis";
import RedisMock from "ioredis-mock";
import { env } from "../config/env.js";

export type RedisLike = Redis;

let redisClient: RedisLike | null = null;
let subscriberClient: RedisLike | null = null;

export function isRealRedisMode(): boolean {
  if (env.STORAGE_MODE === "embedded") return false;
  if (env.STORAGE_MODE === "postgres" && env.REDIS_URL) return true;
  return Boolean(env.REDIS_URL && env.REDIS_URL.trim().length > 0);
}

function createClient(): RedisLike {
  if (isRealRedisMode()) {
    return new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: false,
    });
  }
  const MockCtor = RedisMock as unknown as new () => RedisLike;
  return new MockCtor();
}

export function getRedis(): RedisLike {
  if (!redisClient) {
    redisClient = createClient();
  }
  return redisClient;
}

export function getSubscriberRedis(): RedisLike {
  if (!subscriberClient) {
    if (isRealRedisMode()) {
      subscriberClient = createClient();
    } else {
      // ioredis-mock shares pub/sub channels across instances created with new RedisMock()
      subscriberClient = createClient();
    }
  }
  return subscriberClient;
}

export async function closeRedis(): Promise<void> {
  if (subscriberClient) {
    await subscriberClient.quit().catch(() => {});
    subscriberClient = null;
  }
  if (redisClient) {
    await redisClient.quit().catch(() => {});
    redisClient = null;
  }
}
