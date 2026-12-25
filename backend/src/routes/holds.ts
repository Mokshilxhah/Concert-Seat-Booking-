import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { requireAdmissionToken } from "../middleware/waitingRoom.js";
import { idempotencyMiddleware } from "../middleware/idempotency.js";
import {
  createSeatHold,
  getSeatHold,
  HoldError,
  releaseSeatHold,
} from "../services/holdService.js";

export const holdsRouter = Router();

const CreateHoldSchema = z.object({
  showId: z.string().min(1).max(80),
  seatIds: z.array(z.number().int().positive()).min(1).max(10),
  holdDurationSec: z.number().int().min(2).max(600).optional(),
});

holdsRouter.post(
  "/",
  requireAuth,
  requireAdmissionToken,
  idempotencyMiddleware("create_hold"),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = CreateHoldSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid seat hold request" });
        return;
      }

      const hold = await createSeatHold({
        showId: parsed.data.showId,
        userId: req.user!.id,
        seatIds: parsed.data.seatIds,
        holdDurationSec: parsed.data.holdDurationSec,
      });
      res.status(201).json({ hold });
    } catch (err) {
      if (err instanceof HoldError) {
        res.status(err.statusCode).json({
          error: err.message,
          ...(err.details || {}),
        });
        return;
      }
      next(err);
    }
  }
);

holdsRouter.get(
  "/:holdId",
  requireAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const hold = await getSeatHold(String(req.params.holdId), req.user!.id);
      res.json({ hold });
    } catch (err) {
      if (err instanceof HoldError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  }
);

holdsRouter.delete(
  "/:holdId",
  requireAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await releaseSeatHold(
        String(req.params.holdId),
        req.user!.id
      );
      res.json(result);
    } catch (err) {
      if (err instanceof HoldError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  }
);
