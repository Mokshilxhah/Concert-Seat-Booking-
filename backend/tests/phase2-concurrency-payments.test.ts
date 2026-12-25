import "./setup-env.js";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

import { createApp } from "../src/app.js";
import { closeDatabase, initDatabase, query } from "../src/db/client.js";
import { closeRedis } from "../src/cache/redis.js";
import { seedDatabase } from "../src/db/seed.js";
import { reclaimExpiredHolds } from "../src/services/holdService.js";
import { env } from "../src/config/env.js";

const app = createApp();
const SHOW_ID = "show-diljit-ludhiana";

async function createAdmittedUser(email: string, name: string) {
  const authRes = await request(app)
    .post("/api/auth/google/demo")
    .send({ email, name });
  assert.equal(authRes.status, 200);
  const jwt = authRes.body.token as string;

  const queueRes = await request(app)
    .post(`/api/queue/${SHOW_ID}/join`)
    .set("Authorization", `Bearer ${jwt}`);
  assert.equal(queueRes.status, 200);
  assert.equal(queueRes.body.admitted, true);

  return {
    userId: authRes.body.user.id as string,
    jwt,
    admissionToken: queueRes.body.admissionToken as string,
  };
}

test.before(async () => {
  await initDatabase();
  await seedDatabase({
    seatsPerSection: 25,
    onlyShowId: SHOW_ID,
  });
});

test.after(async () => {
  await closeDatabase();
  await closeRedis();
});

test("Redis seat map caches responses (MISS -> HIT) and invalidates on hold", async () => {
  const first = await request(app).get(`/api/shows/${SHOW_ID}/sections/VIP-1`);
  assert.equal(first.status, 200);
  assert.equal(first.headers["x-cache"], "MISS");
  assert.equal(first.body.seats.length, 25);

  const second = await request(app).get(`/api/shows/${SHOW_ID}/sections/VIP-1`);
  assert.equal(second.status, 200);
  assert.equal(second.headers["x-cache"], "HIT");

  const user = await createAdmittedUser("cache.user@example.com", "Cache User");
  const seatId = first.body.seats[0].id as number;

  const holdRes = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .send({ showId: SHOW_ID, seatIds: [seatId] });
  assert.equal(holdRes.status, 201);

  // Cache should have been invalidated by the hold
  const afterHold = await request(app).get(`/api/shows/${SHOW_ID}/sections/VIP-1`);
  assert.equal(afterHold.headers["x-cache"], "MISS");
  const heldSeat = afterHold.body.seats.find((s: { id: number }) => s.id === seatId);
  assert.equal(heldSeat.status, "HELD");

  // Clean up hold
  await request(app)
    .delete(`/api/holds/${holdRes.body.hold.holdId}`)
    .set("Authorization", `Bearer ${user.jwt}`);
});

test("No double selling: 50 concurrent hold requests for the same seat yield strictly 1 winner", async () => {
  const secRes = await request(app).get(`/api/shows/${SHOW_ID}/sections/VIP-1`);
  const targetSeatId = secRes.body.seats[1].id as number;

  const users = await Promise.all(
    Array.from({ length: 50 }, (_, idx) =>
      createAdmittedUser(`herd.${idx}@example.com`, `Herd ${idx}`)
    )
  );

  const results = await Promise.all(
    users.map((u) =>
      request(app)
        .post("/api/holds")
        .set("Authorization", `Bearer ${u.jwt}`)
        .set("x-admission-token", u.admissionToken)
        .send({ showId: SHOW_ID, seatIds: [targetSeatId] })
    )
  );

  const winners = results.filter((r) => r.status === 201);
  const conflicts = results.filter((r) => r.status === 409);

  assert.equal(winners.length, 1);
  assert.equal(conflicts.length, 49);

  // Clean up winner hold
  await request(app)
    .delete(`/api/holds/${winners[0].body.hold.holdId}`)
    .set("Authorization", `Bearer ${users[results.indexOf(winners[0])].jwt}`);
});

test("Multi-seat holds: all-or-nothing atomicity and deadlock-free cyclic requests", async () => {
  const secRes = await request(app).get(`/api/shows/${SHOW_ID}/sections/PLT-1`);
  const [s1, s2, s3, s4] = secRes.body.seats.slice(0, 4).map((s: { id: number }) => s.id);

  const [u1, u2, u3] = await Promise.all([
    createAdmittedUser("cycle1@example.com", "Cycle 1"),
    createAdmittedUser("cycle2@example.com", "Cycle 2"),
    createAdmittedUser("cycle3@example.com", "Cycle 3"),
  ]);

  // Cyclic overlapping seat orders: [s1, s2] vs [s2, s3] vs [s3, s1]
  const cycleResults = await Promise.all([
    request(app)
      .post("/api/holds")
      .set("Authorization", `Bearer ${u1.jwt}`)
      .set("x-admission-token", u1.admissionToken)
      .send({ showId: SHOW_ID, seatIds: [s1, s2] }),
    request(app)
      .post("/api/holds")
      .set("Authorization", `Bearer ${u2.jwt}`)
      .set("x-admission-token", u2.admissionToken)
      .send({ showId: SHOW_ID, seatIds: [s2, s3] }),
    request(app)
      .post("/api/holds")
      .set("Authorization", `Bearer ${u3.jwt}`)
      .set("x-admission-token", u3.admissionToken)
      .send({ showId: SHOW_ID, seatIds: [s3, s1] }),
  ]);

  const cycleWinners = cycleResults.filter((r) => r.status === 201);
  assert.equal(cycleWinners.length, 1);

  // All-or-nothing test: requesting [heldSeat, freeSeat s4] must fail and leave s4 AVAILABLE
  const winnerSeatIds = cycleWinners[0].body.hold.seats.map((s: { id: number }) => s.id);
  const partialAttempt = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${u3.jwt}`)
    .set("x-admission-token", u3.admissionToken)
    .send({ showId: SHOW_ID, seatIds: [winnerSeatIds[0], s4] });
  assert.equal(partialAttempt.status, 409);

  const s4Db = await query<{ status: string }>(
    "SELECT status FROM seats WHERE id = $1",
    [s4]
  );
  assert.equal(s4Db.rows[0].status, "AVAILABLE");

  // Clean up
  const winnerIdx = cycleResults.indexOf(cycleWinners[0]);
  const winnerUser = [u1, u2, u3][winnerIdx];
  await request(app)
    .delete(`/api/holds/${cycleWinners[0].body.hold.holdId}`)
    .set("Authorization", `Bearer ${winnerUser.jwt}`);
});

test("Expiry vs. payment race: expired hold rejects payment (410) and sweeper reclaims seat", async () => {
  const secRes = await request(app).get(`/api/shows/${SHOW_ID}/sections/GLD-1`);
  const seatId = secRes.body.seats[0].id as number;
  const user = await createAdmittedUser("expiry@example.com", "Expiry User");

  const holdRes = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .send({ showId: SHOW_ID, seatIds: [seatId], holdDurationSec: 2 });
  assert.equal(holdRes.status, 201);
  const holdId = holdRes.body.hold.holdId as string;

  const orderRes = await request(app)
    .post("/api/payments/razorpay/order")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({ holdId });
  assert.equal(orderRes.status, 201);

  // Wait past 2-second hold expiry
  await new Promise((r) => setTimeout(r, 2300));

  const payRes = await request(app)
    .post("/api/payments/razorpay/authorize-and-confirm")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({
      razorpayOrderId: orderRes.body.order.orderId,
      method: "upi",
    });
  assert.equal(payRes.status, 410);

  await reclaimExpiredHolds();
  const seatCheck = await query<{ status: string }>(
    "SELECT status FROM seats WHERE id = $1",
    [seatId]
  );
  assert.equal(seatCheck.rows[0].status, "AVAILABLE");
});

test("Paid-but-no-seat guard: auto-voids/refunds if DB confirmation fails and leaves seat free", async () => {
  const secRes = await request(app).get(`/api/shows/${SHOW_ID}/sections/GLD-1`);
  const seatId = secRes.body.seats[1].id as number;
  const user = await createAdmittedUser("refund@example.com", "Refund User");

  const holdRes = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .send({ showId: SHOW_ID, seatIds: [seatId] });
  const holdId = holdRes.body.hold.holdId as string;

  const orderRes = await request(app)
    .post("/api/payments/razorpay/order")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({ holdId });
  const orderId = orderRes.body.order.orderId as string;

  const raceRes = await request(app)
    .post("/api/payments/razorpay/authorize-and-confirm")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({
      razorpayOrderId: orderId,
      method: "card",
      simulate: { forcePreCapturedRace: true },
    });
  assert.equal(raceRes.status, 409);
  assert.equal(raceRes.body.paymentStatus, "REFUNDED");

  const seatCheck = await query<{ status: string }>(
    "SELECT status FROM seats WHERE id = $1",
    [seatId]
  );
  assert.equal(seatCheck.rows[0].status, "AVAILABLE");
});

test("End-to-end Razorpay 2-phase confirm, idempotent double-click replay, and webhook deduplication", async () => {
  const secRes = await request(app).get(`/api/shows/${SHOW_ID}/sections/SLV-1`);
  const seatIds = [secRes.body.seats[0].id as number, secRes.body.seats[1].id as number];
  const user = await createAdmittedUser("winner@example.com", "Winner User");

  const holdIdemKey = `hold-idem-${Date.now()}`;
  const hold1 = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .set("Idempotency-Key", holdIdemKey)
    .send({ showId: SHOW_ID, seatIds });
  assert.equal(hold1.status, 201);

  // Duplicate hold click with same Idempotency-Key replays exact holdId
  const hold2 = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .set("Idempotency-Key", holdIdemKey)
    .send({ showId: SHOW_ID, seatIds });
  assert.equal(hold2.status, 201);
  assert.equal(hold2.headers["x-idempotent-replay"], "true");
  assert.equal(hold2.body.hold.holdId, hold1.body.hold.holdId);

  // Reusing same Idempotency-Key with different payload rejected with 422
  const holdMismatch = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .set("Idempotency-Key", holdIdemKey)
    .send({ showId: SHOW_ID, seatIds: [secRes.body.seats[2].id] });
  assert.equal(holdMismatch.status, 422);

  // Create Razorpay Order
  const orderRes = await request(app)
    .post("/api/payments/razorpay/order")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({ holdId: hold1.body.hold.holdId });
  assert.equal(orderRes.status, 201);
  const razorpayOrderId = orderRes.body.order.orderId as string;

  // Double-click payment confirm with Idempotency-Key -> charged once!
  const payIdemKey = `pay-idem-${Date.now()}`;
  const [pay1, pay2] = await Promise.all([
    request(app)
      .post("/api/payments/razorpay/authorize-and-confirm")
      .set("Authorization", `Bearer ${user.jwt}`)
      .set("Idempotency-Key", payIdemKey)
      .send({ razorpayOrderId, method: "upi" }),
    request(app)
      .post("/api/payments/razorpay/authorize-and-confirm")
      .set("Authorization", `Bearer ${user.jwt}`)
      .set("Idempotency-Key", payIdemKey)
      .send({ razorpayOrderId, method: "upi" }),
  ]);

  assert.equal(pay1.status, 200);
  assert.equal(pay2.status, 200);
  assert.equal(pay1.body.receipt.bookingId, pay2.body.receipt.bookingId);
  assert.equal(pay1.body.receipt.status, "CONFIRMED");
  assert.equal(pay1.body.receipt.paymentStatus, "CAPTURED");

  // Signed Razorpay webhook delivered twice -> deduplicated on second delivery
  const webhookBody = {
    eventId: `evt_${Date.now()}`,
    eventType: "payment.captured",
    razorpayOrderId,
    razorpayPaymentId: pay1.body.receipt.razorpayPaymentId,
  };
  const rawWebhook = JSON.stringify(webhookBody);
  const sig = crypto
    .createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawWebhook)
    .digest("hex");

  const wh1 = await request(app)
    .post("/api/payments/razorpay/webhook")
    .set("Content-Type", "application/json")
    .set("x-razorpay-signature", sig)
    .send(rawWebhook);
  assert.equal(wh1.status, 200);
  assert.equal(wh1.body.deduplicated, false);

  const wh2 = await request(app)
    .post("/api/payments/razorpay/webhook")
    .set("Content-Type", "application/json")
    .set("x-razorpay-signature", sig)
    .send(rawWebhook);
  assert.equal(wh2.status, 200);
  assert.equal(wh2.body.deduplicated, true);

  // Invalid webhook signature rejected
  const badWh = await request(app)
    .post("/api/payments/razorpay/webhook")
    .set("Content-Type", "application/json")
    .set("x-razorpay-signature", "deadbeef")
    .send(rawWebhook);
  assert.equal(badWh.status, 401);

  // GET /api/bookings returns confirmed ticket with seats
  const bookingsRes = await request(app)
    .get("/api/bookings")
    .set("Authorization", `Bearer ${user.jwt}`);
  assert.equal(bookingsRes.status, 200);
  assert.equal(bookingsRes.body.bookings.length, 1);
  assert.equal(bookingsRes.body.bookings[0].status, "CONFIRMED");
  assert.equal(bookingsRes.body.bookings[0].seats.length, 2);
});

test("Failure recovery: failAuthorize, failCapture rollback, and stale JWT 401 check", async () => {
  const secRes = await request(app).get(`/api/shows/${SHOW_ID}/sections/SLV-2`);
  const seatAuthFail = secRes.body.seats[0].id as number;
  const seatCaptureFail = secRes.body.seats[1].id as number;
  const user = await createAdmittedUser("recovery@example.com", "Recovery User");

  // 1. failAuthorize preserves unexpired hold -> user can release it explicitly
  const hold1 = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .send({ showId: SHOW_ID, seatIds: [seatAuthFail] });
  const ord1 = await request(app)
    .post("/api/payments/razorpay/order")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({ holdId: hold1.body.hold.holdId });
  const failAuthRes = await request(app)
    .post("/api/payments/razorpay/authorize-and-confirm")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({
      razorpayOrderId: ord1.body.order.orderId,
      method: "card",
      simulate: { failAuthorize: true },
    });
  assert.equal(failAuthRes.status, 402);

  const relRes = await request(app)
    .delete(`/api/holds/${hold1.body.hold.holdId}`)
    .set("Authorization", `Bearer ${user.jwt}`);
  assert.equal(relRes.status, 200);

  // 2. failCapture triggers compensating rollback (voids payment, frees seat)
  const hold2 = await request(app)
    .post("/api/holds")
    .set("Authorization", `Bearer ${user.jwt}`)
    .set("x-admission-token", user.admissionToken)
    .send({ showId: SHOW_ID, seatIds: [seatCaptureFail] });
  const ord2 = await request(app)
    .post("/api/payments/razorpay/order")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({ holdId: hold2.body.hold.holdId });
  const failCapRes = await request(app)
    .post("/api/payments/razorpay/authorize-and-confirm")
    .set("Authorization", `Bearer ${user.jwt}`)
    .send({
      razorpayOrderId: ord2.body.order.orderId,
      method: "upi",
      simulate: { failCapture: true },
    });
  assert.equal(failCapRes.status, 502);
  assert.equal(failCapRes.body.paymentStatus, "VOIDED");

  const seatCheck = await query<{ status: string }>(
    "SELECT status FROM seats WHERE id = $1",
    [seatCaptureFail]
  );
  assert.equal(seatCheck.rows[0].status, "AVAILABLE");

  // 3. Stale JWT for missing user returns 401 cleanly instead of FK 500
  const { issueJwt } = await import("../src/services/authService.js");
  const ghostJwt = issueJwt({
    id: crypto.randomUUID(),
    email: "ghost@example.com",
    name: "Ghost",
  });
  const ghostRes = await request(app)
    .get("/api/bookings")
    .set("Authorization", `Bearer ${ghostJwt}`);
  assert.equal(ghostRes.status, 401);
});
