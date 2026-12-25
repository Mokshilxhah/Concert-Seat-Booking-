import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { idempotencyMiddleware } from "../middleware/idempotency.js";
import {
  authorizeAndConfirmPayment,
  createRazorpayOrder,
  PaymentError,
  processRazorpayWebhook,
} from "../services/paymentService.js";

export const paymentsRouter = Router();

const CreateOrderSchema = z.object({
  holdId: z.string().uuid(),
});

const AuthorizeConfirmSchema = z.object({
  razorpayOrderId: z.string().min(5).max(80),
  method: z.enum(["upi", "card", "netbanking", "wallet"]).default("upi"),
  simulate: z
    .object({
      delayMs: z.number().int().min(0).max(15000).optional(),
      failAuthorize: z.boolean().optional(),
      failCapture: z.boolean().optional(),
      forcePreCapturedRace: z.boolean().optional(),
    })
    .optional(),
});

const WebhookSchema = z.object({
  eventId: z.string().min(3).max(128),
  eventType: z.string().min(3).max(64),
  razorpayOrderId: z.string().min(5).max(80),
  razorpayPaymentId: z.string().optional(),
});

paymentsRouter.post(
  "/razorpay/order",
  requireAuth,
  idempotencyMiddleware("create_payment_order"),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = CreateOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Valid holdId is required" });
        return;
      }

      const order = await createRazorpayOrder({
        holdId: parsed.data.holdId,
        userId: req.user!.id,
      });
      res.status(201).json({ order });
    } catch (err) {
      if (err instanceof PaymentError) {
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

paymentsRouter.post(
  "/razorpay/authorize-and-confirm",
  requireAuth,
  idempotencyMiddleware("authorize_and_confirm"),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = AuthorizeConfirmSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid payment confirmation payload" });
        return;
      }

      const receipt = await authorizeAndConfirmPayment({
        razorpayOrderId: parsed.data.razorpayOrderId,
        userId: req.user!.id,
        method: parsed.data.method,
        simulate: parsed.data.simulate,
      });
      res.status(200).json({ receipt });
    } catch (err) {
      if (err instanceof PaymentError) {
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

paymentsRouter.post("/razorpay/webhook", async (req, res, next) => {
  try {
    const parsed = WebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid webhook payload" });
      return;
    }

    const signature = req.header("x-razorpay-signature") || "";
    const rawBody =
      (req as typeof req & { rawBody?: string }).rawBody ||
      JSON.stringify(req.body);

    const result = await processRazorpayWebhook({
      ...parsed.data,
      rawBody,
      signature,
    });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof PaymentError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  }
});
