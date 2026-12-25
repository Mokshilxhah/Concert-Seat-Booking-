import crypto from "node:crypto";
import { Router } from "express";
import {
  getWaitingRoomStatus,
  joinWaitingRoom,
  requireAdmissionToken,
} from "../middleware/waitingRoom.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";

export const queueRouter = Router();

queueRouter.post(
  "/:showId/join",
  requireAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const showId = String(req.params.showId);
      const sessionId = req.user?.id || crypto.randomUUID();
      const status = await joinWaitingRoom(showId, sessionId);
      res.json(status);
    } catch (err) {
      next(err);
    }
  }
);

queueRouter.get(
  "/:showId/status",
  requireAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const showId = String(req.params.showId);
      const sessionId = req.user?.id || "";
      const status = await getWaitingRoomStatus(showId, sessionId);
      res.json(status);
    } catch (err) {
      next(err);
    }
  }
);

// Lightweight endpoint to verify an admission token on demand
queueRouter.get(
  "/:showId/verify-pass",
  requireAuth,
  requireAdmissionToken,
  (_req, res) => {
    res.json({ valid: true });
  }
);
