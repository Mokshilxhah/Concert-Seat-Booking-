import crypto from "node:crypto";
import { env } from "../config/env.js";
import { query, withTransaction } from "../db/client.js";
import {
  invalidateSeatCaches,
  publishSeatEvent,
} from "./seatMapService.js";

export interface HeldSeatDetail {
  id: number;
  sectionCode: string;
  rowLabel: string;
  seatNumber: number;
  priceInr: number;
}

export interface HoldDto {
  holdId: string;
  showId: string;
  userId: string;
  status: "ACTIVE" | "CONFIRMING" | "COMPLETED" | "EXPIRED" | "RELEASED";
  expiresAt: string;
  remainingSec: number;
  totalAmountInr: number;
  seats: HeldSeatDetail[];
}

export class HoldError extends Error {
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

export async function createSeatHold(input: {
  showId: string;
  userId: string;
  seatIds: number[];
  holdDurationSec?: number;
}): Promise<HoldDto> {
  const uniqueSortedIds = [...new Set(input.seatIds)].sort((a, b) => a - b);
  if (uniqueSortedIds.length === 0 || uniqueSortedIds.length > 10) {
    throw new HoldError(400, "Select between 1 and 10 seats per booking");
  }

  const durationSec = Math.min(
    600,
    Math.max(2, input.holdDurationSec ?? env.HOLD_DURATION_SECONDS)
  );

  const holdId = crypto.randomUUID();
  const affectedSections: string[] = [];

  const result = await withTransaction(async (tx) => {
    // Deterministic ascending ORDER BY id FOR UPDATE prevents multi-seat deadlocks
    const seatsRes = await tx.query<{
      id: string;
      section_code: string;
      row_label: string;
      seat_number: number;
      price_inr: number;
      status: string;
      is_hold_expired: boolean;
    }>(
      `SELECT
         id::text,
         section_code,
         row_label,
         seat_number,
         price_inr,
         status,
         (hold_expires_at IS NOT NULL AND hold_expires_at <= NOW()) AS is_hold_expired
       FROM seats
       WHERE show_id = $1 AND id = ANY($2::bigint[])
       ORDER BY id ASC
       FOR UPDATE`,
      [input.showId, uniqueSortedIds]
    );

    if (seatsRes.rows.length !== uniqueSortedIds.length) {
      throw new HoldError(404, "One or more selected seats do not exist");
    }

    const conflicts = seatsRes.rows.filter(
      (s) => !(s.status === "AVAILABLE" || (s.status === "HELD" && s.is_hold_expired))
    );

    if (conflicts.length > 0) {
      throw new HoldError(409, "One or more seats are no longer available", {
        conflictingSeats: conflicts.map((c) => ({
          id: Number(c.id),
          sectionCode: c.section_code,
          label: `${c.row_label}${c.seat_number}`,
          status: c.status,
        })),
      });
    }

    const holdRes = await tx.query<{ expires_at: string }>(
      `INSERT INTO seat_holds (id, show_id, user_id, status, expires_at)
       VALUES ($1, $2, $3, 'ACTIVE', NOW() + ($4 * INTERVAL '1 second'))
       RETURNING expires_at::text`,
      [holdId, input.showId, input.userId, durationSec]
    );
    const expiresAt = holdRes.rows[0].expires_at;

    // Atomic conditional update as second layer of safety
    const updateRes = await tx.query<{ id: string }>(
      `UPDATE seats
       SET status = 'HELD',
           hold_id = $1,
           hold_expires_at = $2::timestamptz,
           updated_at = NOW()
       WHERE show_id = $3
         AND id = ANY($4::bigint[])
         AND (
           status = 'AVAILABLE'
           OR (status = 'HELD' AND hold_expires_at <= NOW())
         )
       RETURNING id::text`,
      [holdId, expiresAt, input.showId, uniqueSortedIds]
    );

    if (updateRes.rowCount !== uniqueSortedIds.length) {
      throw new HoldError(409, "Seats were claimed concurrently. Please retry.");
    }

    const holdIdArr = uniqueSortedIds.map(() => holdId);
    await tx.query(
      `INSERT INTO hold_seats (hold_id, seat_id)
       SELECT * FROM UNNEST($1::uuid[], $2::bigint[])`,
      [holdIdArr, uniqueSortedIds]
    );

    const seats: HeldSeatDetail[] = seatsRes.rows.map((r) => {
      affectedSections.push(r.section_code);
      return {
        id: Number(r.id),
        sectionCode: r.section_code,
        rowLabel: r.row_label,
        seatNumber: Number(r.seat_number),
        priceInr: Number(r.price_inr),
      };
    });

    const totalAmountInr = seats.reduce((sum, s) => sum + s.priceInr, 0);

    return {
      holdId,
      showId: input.showId,
      userId: input.userId,
      status: "ACTIVE" as const,
      expiresAt,
      remainingSec: durationSec,
      totalAmountInr,
      seats,
    };
  });

  await invalidateSeatCaches(input.showId, affectedSections);
  await publishSeatEvent({
    type: "HOLD_CREATED",
    showId: input.showId,
    sectionCodes: [...new Set(affectedSections)],
    seatIds: uniqueSortedIds,
    timestamp: new Date().toISOString(),
  });

  return result;
}

export async function getSeatHold(
  holdId: string,
  userId: string
): Promise<HoldDto> {
  const holdRes = await query<{
    id: string;
    show_id: string;
    user_id: string;
    status: HoldDto["status"];
    expires_at: string;
    remaining_sec: number;
  }>(
    `SELECT
       id,
       show_id,
       user_id,
       CASE
         WHEN status = 'ACTIVE' AND expires_at <= NOW() THEN 'EXPIRED'
         ELSE status
       END AS status,
       expires_at::text,
       GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (expires_at - NOW()))))::int AS remaining_sec
     FROM seat_holds
     WHERE id = $1`,
    [holdId]
  );

  const hold = holdRes.rows[0];
  if (!hold) {
    throw new HoldError(404, "Hold not found");
  }
  if (hold.user_id !== userId) {
    throw new HoldError(403, "You do not own this hold");
  }

  const seatsRes = await query<{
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
    [holdId]
  );

  const seats: HeldSeatDetail[] = seatsRes.rows.map((r) => ({
    id: Number(r.id),
    sectionCode: r.section_code,
    rowLabel: r.row_label,
    seatNumber: Number(r.seat_number),
    priceInr: Number(r.price_inr),
  }));

  return {
    holdId: hold.id,
    showId: hold.show_id,
    userId: hold.user_id,
    status: hold.status,
    expiresAt: hold.expires_at,
    remainingSec: Number(hold.remaining_sec),
    totalAmountInr: seats.reduce((sum, s) => sum + s.priceInr, 0),
    seats,
  };
}

export async function releaseSeatHold(
  holdId: string,
  userId: string
): Promise<{ released: boolean; seatIds: number[] }> {
  let showId = "";
  let affectedSections: string[] = [];
  let seatIds: number[] = [];

  await withTransaction(async (tx) => {
    const holdRes = await tx.query<{
      id: string;
      show_id: string;
      user_id: string;
      status: string;
    }>(
      `SELECT id, show_id, user_id, status
       FROM seat_holds
       WHERE id = $1
       FOR UPDATE`,
      [holdId]
    );

    const hold = holdRes.rows[0];
    if (!hold) {
      throw new HoldError(404, "Hold not found");
    }
    if (hold.user_id !== userId) {
      throw new HoldError(403, "You do not own this hold");
    }
    if (hold.status !== "ACTIVE") {
      throw new HoldError(
        409,
        `Cannot release hold in status ${hold.status}`
      );
    }

    showId = hold.show_id;

    const releasedSeats = await tx.query<{ id: string; section_code: string }>(
      `UPDATE seats
       SET status = 'AVAILABLE',
           hold_id = NULL,
           hold_expires_at = NULL,
           updated_at = NOW()
       WHERE hold_id = $1 AND status = 'HELD'
       RETURNING id::text, section_code`,
      [holdId]
    );

    seatIds = releasedSeats.rows.map((r) => Number(r.id));
    affectedSections = releasedSeats.rows.map((r) => r.section_code);

    await tx.query(
      `UPDATE seat_holds
       SET status = 'RELEASED', updated_at = NOW()
       WHERE id = $1`,
      [holdId]
    );
  });

  if (showId && affectedSections.length > 0) {
    await invalidateSeatCaches(showId, affectedSections);
    await publishSeatEvent({
      type: "HOLD_RELEASED",
      showId,
      sectionCodes: [...new Set(affectedSections)],
      seatIds,
      timestamp: new Date().toISOString(),
    });
  }

  return { released: true, seatIds };
}

export async function reclaimExpiredHolds(): Promise<number> {
  const reclaimed = await withTransaction(async (tx) => {
    const expiredSeats = await tx.query<{
      id: string;
      show_id: string;
      section_code: string;
    }>(
      `UPDATE seats
       SET status = 'AVAILABLE',
           hold_id = NULL,
           hold_expires_at = NULL,
           updated_at = NOW()
       WHERE status = 'HELD' AND hold_expires_at <= NOW()
       RETURNING id::text, show_id, section_code`
    );

    await tx.query(
      `UPDATE seat_holds
       SET status = 'EXPIRED', updated_at = NOW()
       WHERE status = 'ACTIVE' AND expires_at <= NOW()`
    );

    // Reclaim stale CONFIRMING holds whose gateway grace period lapsed without AUTHORIZED/CONFIRMED booking
    const staleConfirming = await tx.query<{ id: string }>(
      `UPDATE seat_holds sh
       SET status = 'EXPIRED', updated_at = NOW()
       WHERE sh.status = 'CONFIRMING'
         AND sh.confirming_deadline IS NOT NULL
         AND sh.confirming_deadline <= NOW()
         AND NOT EXISTS (
           SELECT 1 FROM bookings b
           WHERE b.hold_id = sh.id AND b.status IN ('AUTHORIZED', 'CONFIRMED')
         )
       RETURNING sh.id`
    );

    if (staleConfirming.rows.length > 0) {
      const staleIds = staleConfirming.rows.map((r) => r.id);
      const staleSeats = await tx.query<{
        id: string;
        show_id: string;
        section_code: string;
      }>(
        `UPDATE seats
         SET status = 'AVAILABLE',
             hold_id = NULL,
             hold_expires_at = NULL,
             updated_at = NOW()
         WHERE hold_id = ANY($1::uuid[]) AND status = 'CONFIRMING'
         RETURNING id::text, show_id, section_code`,
        [staleIds]
      );
      expiredSeats.rows.push(...staleSeats.rows);
    }

    return expiredSeats.rows;
  });

  if (reclaimed.length === 0) return 0;

  const byShow = new Map<string, { sections: Set<string>; seatIds: number[] }>();
  for (const row of reclaimed) {
    let entry = byShow.get(row.show_id);
    if (!entry) {
      entry = { sections: new Set(), seatIds: [] };
      byShow.set(row.show_id, entry);
    }
    entry.sections.add(row.section_code);
    entry.seatIds.push(Number(row.id));
  }

  for (const [showId, info] of byShow.entries()) {
    const sectionCodes = [...info.sections];
    await invalidateSeatCaches(showId, sectionCodes);
    await publishSeatEvent({
      type: "HOLDS_EXPIRED",
      showId,
      sectionCodes,
      seatIds: info.seatIds,
      timestamp: new Date().toISOString(),
    });
  }

  return reclaimed.length;
}

export function startHoldExpirySweeper(intervalMs = 5000): () => void {
  const timer = setInterval(() => {
    reclaimExpiredHolds().catch((err) => {
      console.error("[HoldSweeper Error]", err);
    });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
