import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { getRedis } from "../cache/redis.js";
import { env } from "../config/env.js";

export interface AdmissionClaims {
  showId: string;
  sessionId: string;
  exp: number;
}

export interface QueueStatus {
  showId: string;
  sessionId: string;
  position: number;
  totalInQueue: number;
  admitted: boolean;
  estimatedWaitSec: number;
  admissionToken?: string;
}

function signToken(payload: AdmissionClaims): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", env.WAITING_ROOM_SECRET)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyAdmissionToken(
  token: string,
  expectedShowId: string
): AdmissionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;

  const expectedSig = crypto
    .createHmac("sha256", env.WAITING_ROOM_SECRET)
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as AdmissionClaims;
    if (parsed.showId !== expectedShowId) return null;
    if (parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function queueKey(showId: string): string {
  return `waiting_room:${showId}`;
}

function openAtKey(showId: string): string {
  return `waiting_room_open_at:${showId}`;
}

export async function joinWaitingRoom(
  showId: string,
  sessionId: string
): Promise<QueueStatus> {
  const redis = getRedis();
  const zKey = queueKey(showId);
  const oKey = openAtKey(showId);

  const now = Date.now();
  await redis.set(oKey, String(now), "NX");
  // ZADD NX ensures a refresh never pushes the user back in line
  await redis.zadd(zKey, "NX", now, sessionId);

  return getWaitingRoomStatus(showId, sessionId);
}

export async function getWaitingRoomStatus(
  showId: string,
  sessionId: string
): Promise<QueueStatus> {
  const redis = getRedis();
  const zKey = queueKey(showId);
  const oKey = openAtKey(showId);

  let rank = await redis.zrank(zKey, sessionId);
  if (rank === null) {
    await redis.set(oKey, String(Date.now()), "NX");
    await redis.zadd(zKey, "NX", Date.now(), sessionId);
    rank = (await redis.zrank(zKey, sessionId)) ?? 0;
  }

  const totalInQueue = await redis.zcard(zKey);
  const openAtStr = await redis.get(oKey);
  const openAt = openAtStr ? Number(openAtStr) : Date.now();

  const elapsedSec = Math.max(1, (Date.now() - openAt) / 1000);
  const admittedCapacity = Math.floor(
    elapsedSec * env.WAITING_ROOM_ADMIT_PER_SEC
  );
  const position = rank + 1;
  const admitted = position <= Math.max(1, admittedCapacity);

  const aheadCount = Math.max(0, position - Math.max(1, admittedCapacity));
  const estimatedWaitSec = admitted
    ? 0
    : Math.ceil(aheadCount / env.WAITING_ROOM_ADMIT_PER_SEC);

  if (admitted) {
    const token = signToken({
      showId,
      sessionId,
      exp: Date.now() + 15 * 60 * 1000,
    });
    return {
      showId,
      sessionId,
      position,
      totalInQueue,
      admitted: true,
      estimatedWaitSec: 0,
      admissionToken: token,
    };
  }

  return {
    showId,
    sessionId,
    position,
    totalInQueue,
    admitted: false,
    estimatedWaitSec,
  };
}

export function requireAdmissionToken(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const token = req.header("x-admission-token");
  const showId =
    (req.params.showId as string | undefined) ||
    (req.body?.showId as string | undefined);

  if (!showId) {
    res.status(400).json({ error: "showId is required" });
    return;
  }

  if (!token) {
    res.status(423).json({
      error: "Waiting room admission token required",
    });
    return;
  }

  const claims = verifyAdmissionToken(token, showId);
  if (!claims) {
    res.status(423).json({
      error: "Admission token is invalid or expired. Please rejoin the queue.",
    });
    return;
  }

  (req as Request & { admission?: AdmissionClaims }).admission = claims;
  next();
}
