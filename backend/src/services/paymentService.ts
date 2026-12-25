import crypto from "node:crypto";
import { env } from "../config/env.js";
import { query, withTransaction } from "../db/client.js";
import {
  invalidateSeatCaches,
  publishSeatEvent,
} from "./seatMapService.js";

export type PaymentMethod = "upi" | "card" | "netbanking" | "wallet";

export interface PaymentSimulationOptions {
  delayMs?: number;
  failAuthorize?: boolean;
  failCapture?: boolean;
  forcePreCapturedRace?: boolean;
}

export interface RazorpayOrderDto {
  orderId: string;
  bookingId: string;
  holdId: string;
  showId: string;
  amountPaise: number;
  currency: "INR";
  keyId: string;
  holdExpiresAt: string;
  seats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
    priceInr: number;
  }>;
}

export interface BookingReceiptDto {
  bookingId: string;
  showId: string;
  holdId: string;
  status: "CONFIRMED";
  paymentStatus: "CAPTURED";
  razorpayOrderId: string;
  razorpayPaymentId: string;
  method: PaymentMethod;
  totalAmountInr: number;
  seats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
    priceInr: number;
  }>;
}

export class PaymentError extends Error {
  statusCode: number;
  details?: Record<string, unknown>;
  constructor(
    statusCode: number,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
  }
}

export async function createRazorpayOrder(input: {
  holdId: string;
  userId: string;
}): Promise<RazorpayOrderDto> {
  return withTransaction(async (tx) => {
    const holdRes = await tx.query<{
      id: string;
      show_id: string;
      user_id: string;
      status: string;
      expires_at: string;
      is_expired: boolean;
    }>(
      `SELECT id, show_id, user_id, status, expires_at::text, (expires_at <= NOW()) AS is_expired
       FROM seat_holds
       WHERE id = $1
       FOR UPDATE`,
      [input.holdId]
    );

    const hold = holdRes.rows[0];
    if (!hold) {
      throw new PaymentError(404, "Seat hold not found");
    }
    if (hold.user_id !== input.userId) {
      throw new PaymentError(403, "You do not own this seat hold");
    }
    if (hold.status !== "ACTIVE" || hold.is_expired) {
      throw new PaymentError(410, "Seat hold has expired or is no longer active");
    }

    const seatsRes = await tx.query<{
      id: string;
      section_code: string;
      row_label: string;
      seat_number: number;
      price_inr: number;
    }>(
      `SELECT s.id::text, s.section_code, s.row_label, s.seat_number, s.price_inr
       FROM hold_seats hs
       JOIN seats s ON s.id = hs.seat_id
       WHERE hs.hold_id = $1
       ORDER BY s.id ASC`,
      [input.holdId]
    );

    if (seatsRes.rows.length === 0) {
      throw new PaymentError(400, "No seats attached to this hold");
    }

    const totalInr = seatsRes.rows.reduce(
      (sum, s) => sum + Number(s.price_inr),
      0
    );
    const amountPaise = totalInr * 100;

    // Reuse an existing CREATED order for the same hold if already initialized
    const existingOrder = await tx.query<{
      razorpay_order_id: string;
      booking_id: string;
      status: string;
    }>(
      `SELECT razorpay_order_id, booking_id, status
       FROM payment_orders
       WHERE hold_id = $1 AND status = 'CREATED'
       LIMIT 1`,
      [input.holdId]
    );

    const seats = seatsRes.rows.map((r) => ({
      id: Number(r.id),
      sectionCode: r.section_code,
      rowLabel: r.row_label,
      seatNumber: Number(r.seat_number),
      priceInr: Number(r.price_inr),
    }));

    if (existingOrder.rows[0]) {
      return {
        orderId: existingOrder.rows[0].razorpay_order_id,
        bookingId: existingOrder.rows[0].booking_id,
        holdId: hold.id,
        showId: hold.show_id,
        amountPaise,
        currency: "INR" as const,
        keyId: "rzp_test_ticketpulse",
        holdExpiresAt: hold.expires_at,
        seats,
      };
    }

    const bookingId = crypto.randomUUID();
    const orderUuid = crypto.randomUUID();
    const razorpayOrderId = `order_rzp_${orderUuid.replace(/-/g, "").slice(0, 14)}`;

    await tx.query(
      `INSERT INTO bookings (id, show_id, user_id, hold_id, total_amount_paise, status, razorpay_order_id)
       VALUES ($1, $2, $3, $4, $5, 'PENDING_AUTH', $6)`,
      [bookingId, hold.show_id, input.userId, hold.id, amountPaise, razorpayOrderId]
    );

    await tx.query(
      `INSERT INTO payment_orders (id, booking_id, hold_id, user_id, razorpay_order_id, amount_paise, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'CREATED')`,
      [orderUuid, bookingId, hold.id, input.userId, razorpayOrderId, amountPaise]
    );

    return {
      orderId: razorpayOrderId,
      bookingId,
      holdId: hold.id,
      showId: hold.show_id,
      amountPaise,
      currency: "INR" as const,
      keyId: "rzp_test_ticketpulse",
      holdExpiresAt: hold.expires_at,
      seats,
    };
  });
}

export async function authorizeAndConfirmPayment(input: {
  razorpayOrderId: string;
  userId: string;
  method: PaymentMethod;
  simulate?: PaymentSimulationOptions;
}): Promise<BookingReceiptDto> {
  // Phase 1: Lock order + hold and move unexpired ACTIVE hold -> CONFIRMING
  const prep = await withTransaction(async (tx) => {
    const orderRes = await tx.query<{
      order_uuid: string;
      booking_id: string;
      hold_id: string;
      user_id: string;
      amount_paise: string;
      order_status: string;
      razorpay_payment_id: string | null;
      booking_status: string;
      show_id: string;
    }>(
      `SELECT
         po.id AS order_uuid,
         po.booking_id,
         po.hold_id,
         po.user_id,
         po.amount_paise::text,
         po.status AS order_status,
         po.razorpay_payment_id,
         b.status AS booking_status,
         b.show_id
       FROM payment_orders po
       JOIN bookings b ON b.id = po.booking_id
       WHERE po.razorpay_order_id = $1
       FOR UPDATE`,
      [input.razorpayOrderId]
    );

    const order = orderRes.rows[0];
    if (!order) {
      throw new PaymentError(404, "Razorpay order not found");
    }
    if (order.user_id !== input.userId) {
      throw new PaymentError(403, "You do not own this payment order");
    }

    // Already confirmed earlier -> idempotent return
    if (order.booking_status === "CONFIRMED" && order.order_status === "CAPTURED") {
      const seatsRes = await tx.query<{
        id: string;
        section_code: string;
        row_label: string;
        seat_number: number;
        price_inr: number;
      }>(
        `SELECT s.id::text, s.section_code, s.row_label, s.seat_number, s.price_inr
         FROM booked_seats bs
         JOIN seats s ON s.id = bs.seat_id
         WHERE bs.booking_id = $1
         ORDER BY s.id ASC`,
        [order.booking_id]
      );
      return {
        alreadyConfirmed: true as const,
        receipt: {
          bookingId: order.booking_id,
          showId: order.show_id,
          holdId: order.hold_id,
          status: "CONFIRMED" as const,
          paymentStatus: "CAPTURED" as const,
          razorpayOrderId: input.razorpayOrderId,
          razorpayPaymentId: order.razorpay_payment_id || "",
          method: input.method,
          totalAmountInr: Math.round(Number(order.amount_paise) / 100),
          seats: seatsRes.rows.map((r) => ({
            id: Number(r.id),
            sectionCode: r.section_code,
            rowLabel: r.row_label,
            seatNumber: Number(r.seat_number),
            priceInr: Number(r.price_inr),
          })),
        },
      };
    }

    if (order.order_status === "VOIDED" || order.order_status === "REFUNDED") {
      throw new PaymentError(
        409,
        `Payment already ${order.order_status.toLowerCase()}. Please start a new booking.`
      );
    }

    const holdRes = await tx.query<{
      status: string;
      is_expired: boolean;
    }>(
      `SELECT status, (expires_at <= NOW()) AS is_expired
       FROM seat_holds
       WHERE id = $1
       FOR UPDATE`,
      [order.hold_id]
    );

    const hold = holdRes.rows[0];
    if (!hold || (hold.status === "ACTIVE" && hold.is_expired) || hold.status === "EXPIRED" || hold.status === "RELEASED") {
      // Reclaim cleanly before returning 410 so user is NEVER charged
      await tx.query(
        `UPDATE seat_holds SET status = 'EXPIRED', updated_at = NOW()
         WHERE id = $1 AND status = 'ACTIVE'`,
        [order.hold_id]
      );
      await tx.query(
        `UPDATE seats SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL, updated_at = NOW()
         WHERE hold_id = $1 AND status = 'HELD'`,
        [order.hold_id]
      );
      await tx.query(
        `UPDATE bookings SET status = 'FAILED', failure_reason = 'Hold expired before payment', updated_at = NOW()
         WHERE id = $1 AND status = 'PENDING_AUTH'`,
        [order.booking_id]
      );
      throw new PaymentError(
        410,
        "Your seat hold expired before payment started. You were not charged."
      );
    }

    // Move hold & seats into CONFIRMING so expiry sweeper cannot steal them mid-auth
    if (hold.status === "ACTIVE") {
      await tx.query(
        `UPDATE seat_holds
         SET status = 'CONFIRMING',
             confirming_deadline = NOW() + ($2 * INTERVAL '1 second'),
             updated_at = NOW()
         WHERE id = $1`,
        [order.hold_id, env.CONFIRMING_GRACE_SECONDS]
      );
      await tx.query(
        `UPDATE seats
         SET status = 'CONFIRMING', updated_at = NOW()
         WHERE hold_id = $1 AND status = 'HELD'`,
        [order.hold_id]
      );
    }

    return {
      alreadyConfirmed: false as const,
      order,
    };
  });

  if (prep.alreadyConfirmed) {
    return prep.receipt;
  }

  const { order } = prep;

  // Optional simulated payment gateway latency (to test race / expiry conditions)
  if (input.simulate?.delayMs && input.simulate.delayMs > 0) {
    await new Promise((r) =>
      setTimeout(r, Math.min(15_000, input.simulate!.delayMs!))
    );
  }

  // Phase 2: Fake Razorpay Authorize (Funds held on card/UPI, NOT captured yet)
  if (input.simulate?.failAuthorize) {
    let releasedSections: string[] = [];
    await withTransaction(async (tx) => {
      await tx.query(
        `UPDATE payment_orders
         SET status = 'FAILED', method = $2, failure_reason = 'Authorization declined', updated_at = NOW()
         WHERE id = $1`,
        [order.order_uuid, input.method]
      );
      await tx.query(
        `UPDATE bookings
         SET status = 'FAILED', failure_reason = 'Authorization declined', updated_at = NOW()
         WHERE id = $1`,
        [order.booking_id]
      );
      const holdCheck = await tx.query<{ is_expired: boolean }>(
        `SELECT (expires_at <= NOW()) AS is_expired FROM seat_holds WHERE id = $1 FOR UPDATE`,
        [order.hold_id]
      );
      if (holdCheck.rows[0]?.is_expired) {
        await tx.query(
          `UPDATE seat_holds SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
          [order.hold_id]
        );
        const rel = await tx.query<{ section_code: string }>(
          `UPDATE seats SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL, updated_at = NOW()
           WHERE hold_id = $1 AND status = 'CONFIRMING'
           RETURNING section_code`,
          [order.hold_id]
        );
        releasedSections = rel.rows.map((r) => r.section_code);
      } else {
        await tx.query(
          `UPDATE seat_holds SET status = 'ACTIVE', confirming_deadline = NULL, updated_at = NOW() WHERE id = $1`,
          [order.hold_id]
        );
        await tx.query(
          `UPDATE seats SET status = 'HELD', updated_at = NOW() WHERE hold_id = $1 AND status = 'CONFIRMING'`,
          [order.hold_id]
        );
      }
    });

    if (releasedSections.length > 0) {
      await invalidateSeatCaches(order.show_id, releasedSections);
    }

    throw new PaymentError(402, "Payment authorization declined by Razorpay simulator");
  }

  const razorpayPaymentId = `pay_rzp_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

  await query(
    `UPDATE payment_orders
     SET status = 'AUTHORIZED',
         razorpay_payment_id = $2,
         method = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [order.order_uuid, razorpayPaymentId, input.method]
  );
  await query(
    `UPDATE bookings
     SET status = 'AUTHORIZED',
         razorpay_payment_id = $2,
         updated_at = NOW()
     WHERE id = $1`,
    [order.booking_id, razorpayPaymentId]
  );

  // Phase 3: Confirm seat ownership in PostgreSQL BEFORE capture!
  let confirmedSeats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
    priceInr: number;
  }> = [];

  try {
    confirmedSeats = await withTransaction(async (tx) => {
      if (input.simulate?.forcePreCapturedRace) {
        throw new PaymentError(
          409,
          "Simulated race: seat hold lost during authorization"
        );
      }

      const holdRes = await tx.query<{ status: string }>(
        `SELECT status FROM seat_holds WHERE id = $1 FOR UPDATE`,
        [order.hold_id]
      );
      if (holdRes.rows[0]?.status !== "CONFIRMING") {
        throw new PaymentError(
          409,
          "Seat hold was lost before final confirmation"
        );
      }

      const seatsRes = await tx.query<{
        id: string;
        section_code: string;
        row_label: string;
        seat_number: number;
        price_inr: number;
        status: string;
        hold_id: string | null;
      }>(
        `SELECT s.id::text, s.section_code, s.row_label, s.seat_number, s.price_inr, s.status, s.hold_id
         FROM hold_seats hs
         JOIN seats s ON s.id = hs.seat_id
         WHERE hs.hold_id = $1
         ORDER BY s.id ASC
         FOR UPDATE`,
        [order.hold_id]
      );

      if (
        seatsRes.rows.length === 0 ||
        seatsRes.rows.some(
          (s) => s.status !== "CONFIRMING" || s.hold_id !== order.hold_id
        )
      ) {
        throw new PaymentError(
          409,
          "Seats were claimed by another booking before confirmation"
        );
      }

      const seatIds = seatsRes.rows.map((s) => Number(s.id));
      const showIds = seatIds.map(() => order.show_id);
      const bookingIds = seatIds.map(() => order.booking_id);

      // Physical DB uniqueness check: booked_seats.seat_id is PRIMARY KEY
      await tx.query(
        `INSERT INTO booked_seats (seat_id, show_id, booking_id)
         SELECT * FROM UNNEST($1::bigint[], $2::text[], $3::uuid[])`,
        [seatIds, showIds, bookingIds]
      );

      await tx.query(
        `UPDATE seats
         SET status = 'SOLD', hold_expires_at = NULL, updated_at = NOW()
         WHERE id = ANY($1::bigint[])`,
        [seatIds]
      );

      await tx.query(
        `UPDATE seat_holds
         SET status = 'COMPLETED', updated_at = NOW()
         WHERE id = $1`,
        [order.hold_id]
      );

      await tx.query(
        `UPDATE bookings
         SET status = 'CONFIRMED', updated_at = NOW()
         WHERE id = $1`,
        [order.booking_id]
      );

      return seatsRes.rows.map((r) => ({
        id: Number(r.id),
        sectionCode: r.section_code,
        rowLabel: r.row_label,
        seatNumber: Number(r.seat_number),
        priceInr: Number(r.price_inr),
      }));
    });
  } catch (confirmErr) {
    // Phase 3 failed -> Automatically VOID authorization (or REFUND) so nobody pays without a seat!
    const isSimulatedCapturedRace = Boolean(input.simulate?.forcePreCapturedRace);
    const refundState = isSimulatedCapturedRace ? "REFUNDED" : "VOIDED";

    await withTransaction(async (tx) => {
      await tx.query(
        `UPDATE payment_orders
         SET status = $2,
             failure_reason = 'Seat confirmation failed; automatic reversal executed',
             updated_at = NOW()
         WHERE id = $1`,
        [order.order_uuid, refundState]
      );
      await tx.query(
        `UPDATE bookings
         SET status = $2,
             failure_reason = 'Seat confirmation failed; payment voided/refunded',
             updated_at = NOW()
         WHERE id = $1`,
        [order.booking_id, refundState]
      );
      await tx.query(
        `UPDATE seat_holds
         SET status = 'EXPIRED', updated_at = NOW()
         WHERE id = $1 AND status IN ('ACTIVE', 'CONFIRMING')`,
        [order.hold_id]
      );
      await tx.query(
        `UPDATE seats
         SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL, updated_at = NOW()
         WHERE hold_id = $1 AND status IN ('HELD', 'CONFIRMING')`,
        [order.hold_id]
      );
    });

    const msg =
      refundState === "REFUNDED"
        ? "Seats could not be confirmed; your payment was automatically refunded."
        : "Seats could not be confirmed; authorization was automatically voided (not charged).";

    if (confirmErr instanceof PaymentError) {
      throw new PaymentError(confirmErr.statusCode, msg, {
        paymentStatus: refundState,
        razorpayPaymentId,
      });
    }
    throw new PaymentError(409, msg, {
      paymentStatus: refundState,
      razorpayPaymentId,
    });
  }

  // Phase 4: Capture funds after DB seat confirmation succeeded
  if (input.simulate?.failCapture) {
    // Compensating rollback: void capture, release booked_seats & restore seats so state stays 100% consistent
    const sections = confirmedSeats.map((s) => s.sectionCode);
    await withTransaction(async (tx) => {
      await tx.query("DELETE FROM booked_seats WHERE booking_id = $1", [
        order.booking_id,
      ]);
      await tx.query(
        `UPDATE seats
         SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL, updated_at = NOW()
         WHERE id = ANY($1::bigint[])`,
        [confirmedSeats.map((s) => s.id)]
      );
      await tx.query(
        `UPDATE seat_holds SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
        [order.hold_id]
      );
      await tx.query(
        `UPDATE bookings SET status = 'VOIDED', failure_reason = 'Gateway capture failed', updated_at = NOW() WHERE id = $1`,
        [order.booking_id]
      );
      await tx.query(
        `UPDATE payment_orders SET status = 'VOIDED', failure_reason = 'Gateway capture failed', updated_at = NOW() WHERE id = $1`,
        [order.order_uuid]
      );
    });
    await invalidateSeatCaches(order.show_id, sections);
    throw new PaymentError(
      502,
      "Payment capture failed at gateway; authorization voided and seats released.",
      { paymentStatus: "VOIDED" }
    );
  }

  await query(
    `UPDATE payment_orders SET status = 'CAPTURED', updated_at = NOW() WHERE id = $1`,
    [order.order_uuid]
  );

  const affectedSections = [...new Set(confirmedSeats.map((s) => s.sectionCode))];
  await invalidateSeatCaches(order.show_id, affectedSections);
  await publishSeatEvent({
    type: "SEATS_SOLD",
    showId: order.show_id,
    sectionCodes: affectedSections,
    seatIds: confirmedSeats.map((s) => s.id),
    timestamp: new Date().toISOString(),
  });

  return {
    bookingId: order.booking_id,
    showId: order.show_id,
    holdId: order.hold_id,
    status: "CONFIRMED",
    paymentStatus: "CAPTURED",
    razorpayOrderId: input.razorpayOrderId,
    razorpayPaymentId,
    method: input.method,
    totalAmountInr: Math.round(Number(order.amount_paise) / 100),
    seats: confirmedSeats,
  };
}

export function verifyWebhookSignature(
  payloadString: string,
  signatureHeader: string
): boolean {
  const expected = crypto
    .createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET)
    .update(payloadString)
    .digest("hex");

  const sigBuf = Buffer.from(signatureHeader);
  const expBuf = Buffer.from(expected);
  return (
    sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)
  );
}

export async function processRazorpayWebhook(input: {
  eventId: string;
  eventType: string;
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  rawBody: string;
  signature: string;
}): Promise<{ deduplicated: boolean; eventId: string; action: string }> {
  if (!verifyWebhookSignature(input.rawBody, input.signature)) {
    throw new PaymentError(401, "Invalid Razorpay webhook signature");
  }

  return withTransaction(async (tx) => {
    const insertRes = await tx.query<{ provider_event_id: string }>(
      `INSERT INTO processed_webhooks (provider_event_id, event_type, payload)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (provider_event_id) DO NOTHING
       RETURNING provider_event_id`,
      [input.eventId, input.eventType, input.rawBody]
    );

    if (insertRes.rowCount === 0) {
      return {
        deduplicated: true,
        eventId: input.eventId,
        action: "ignored_duplicate",
      };
    }

    if (input.eventType === "payment.captured") {
      await tx.query(
        `UPDATE payment_orders
         SET status = CASE WHEN status IN ('CREATED', 'AUTHORIZED') THEN 'CAPTURED' ELSE status END,
             razorpay_payment_id = COALESCE(razorpay_payment_id, $2),
             updated_at = NOW()
         WHERE razorpay_order_id = $1`,
        [input.razorpayOrderId, input.razorpayPaymentId || null]
      );
      return {
        deduplicated: false,
        eventId: input.eventId,
        action: "payment_captured_synced",
      };
    }

    if (input.eventType === "refund.processed") {
      await tx.query(
        `UPDATE payment_orders
         SET status = 'REFUNDED', updated_at = NOW()
         WHERE razorpay_order_id = $1`,
        [input.razorpayOrderId]
      );
      await tx.query(
        `UPDATE bookings
         SET status = 'REFUNDED', updated_at = NOW()
         WHERE razorpay_order_id = $1`,
        [input.razorpayOrderId]
      );
      return {
        deduplicated: false,
        eventId: input.eventId,
        action: "refund_synced",
      };
    }

    return {
      deduplicated: false,
      eventId: input.eventId,
      action: "recorded",
    };
  });
}
