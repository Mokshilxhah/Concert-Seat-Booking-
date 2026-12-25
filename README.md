# TicketPulse — High-Concurrency Concert Seat Booking

A scalable concert ticket booking system built with **Next.js**, **Node.js + Express**, **PostgreSQL**, and **Redis**, styled in a BookMyShow-inspired UI with **Google OAuth** and a **2-phase Fake Razorpay** checkout flow.

---

## Design Note: 50,000 Seats & 500,000 Users in 10 Minutes

1. **Absorb the Spike Before It Hits Postgres (Waiting Room + Cached Seat Map):** Five hundred thousand arrivals in 10 minutes (~833 req/s baseline, multi-thousand req/s burst on drop) are gated by a **Redis Sorted-Set (`ZSET`) Virtual Waiting Room** that admits users at a bounded rate using HMAC-signed admission tokens, paired with a **Redis sliding-bucket rate limiter** and **Redis-cached section summaries + SSE Pub/Sub deltas** so browse traffic never touches PostgreSQL.
2. **Zero Double-Selling via Atomic DB State + Physical Uniqueness:** Every hold runs inside a PostgreSQL transaction using `SELECT ... ORDER BY id ASC FOR UPDATE` and a conditional `UPDATE ... WHERE status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at <= NOW())`. Even if caches fail, the `booked_seats (seat_id PRIMARY KEY)` table makes selling the same seat twice physically impossible.
3. **Deadlock-Free, All-or-Nothing Multi-Seat Holds:** Requested seat IDs are deduplicated and sorted deterministically (`ORDER BY id ASC`) before acquiring row locks inside a single ACID transaction, eliminating circular lock waits (deadlocks); if any seat in a group is unavailable, the entire transaction rolls back.
4. **Expiry vs. Payment Race Protection (`HELD -> CONFIRMING -> SOLD`):** Starting checkout atomically moves an unexpired hold into `CONFIRMING` with a short gateway grace deadline. Lazy expiry checks treat expired `HELD` seats as immediately free, while a background sweeper reclaims lapsed holds without ever touching active `CONFIRMING` checkouts.
5. **Prevent "Paid But No Seat" (2-Phase Authorize -> Confirm -> Capture):** Payments first **Authorize** funds (`capture_method: 'manual'`), then **Confirm** seat ownership in PostgreSQL, and **Capture** only after DB commit; if seat confirmation fails in an edge race, authorization is automatically **voided or refunded** so no user pays for a seat they did not receive.
6. **Idempotent Retries & Deduplicated Webhooks:** Hold, order, and payment confirmation endpoints enforce `Idempotency-Key` (serialized via a short Redis `NX` lock + persisted in `idempotency_keys`), while Razorpay webhooks verify `X-Razorpay-Signature` and deduplicate `provider_event_id` in `processed_webhooks`.

---

## Folder Structure

```text
├── docs/Problem Statement.pdf   # Original challenge specification
├── data/                        # Concert poster .webp assets
├── backend/                     # Node.js + Express + TypeScript API (Render)
│   ├── src/
│   │   ├── config/env.ts        # Zod-validated configuration
│   │   ├── db/schema.sql        # PostgreSQL schema & invariants
│   │   ├── db/client.ts         # pg.Pool (prod) + PGlite WASM (zero-infra local)
│   │   ├── db/seed.ts           # Bulk UNNEST seeder (up to 50,000 seats/show)
│   │   ├── cache/redis.ts       # ioredis (prod) + ioredis-mock (local)
│   │   ├── middleware/          # Rate limiter, Waiting Room, Idempotency, JWT Auth
│   │   ├── services/            # Seat map cache/SSE, Holds, Auth, 2-phase Payments
│   │   └── routes/              # /health, /api/auth, /api/queue, /api/shows, /api/holds, /api/payments
│   ├── tests/                   # Auth, waiting room, 50-user race, deadlock, expiry, refund, webhook tests
│   └── Dockerfile
├── frontend/                    # Next.js 15 App Router + Tailwind CSS (Vercel)
│   ├── public/posters/          # Concert .webp posters
│   ├── src/app/page.tsx         # Landing page + 4 live concerts
│   ├── src/app/concerts/[slug]/ # Waiting room + BookMyShow-style seat boxes + checkout
│   └── src/components/          # StaticHeader, ConcertCard, AuthModal, Toaster, RazorpayDummyModal
├── render.yaml                  # Render Blueprint (API + Managed Postgres + Managed Redis)
└── docker-compose.yml           # Local PostgreSQL + Redis + Backend stack
```

---

## Run Locally

### Option A: Zero-Infra Local Dev (Embedded PostgreSQL WASM + In-Memory Redis)

```bash
# Terminal 1 — Backend (http://localhost:4000)
cd backend
npm install
npm run dev

# Terminal 2 — Frontend (http://localhost:3000)
cd frontend
npm install
npm run dev
```

### Option B: With Docker PostgreSQL + Redis

```bash
docker compose up --build
```

### Run Backend Tests (Concurrency, Races, Idempotency, Webhooks)

```bash
cd backend
npx tsc --noEmit
npm test
```

---

## Deploy (Vercel + Render)

### 1. Deploy Backend + PostgreSQL + Redis on Render
1. Push this repository to GitHub.
2. In the Render Dashboard, click **New + -> Blueprint** and select this repo ([render.yaml](render.yaml)).
3. Set the remaining sync-manual env vars on `ticketpulse-api`:
   - `CORS_ORIGIN`: your Vercel domain (e.g. `https://ticketpulse.vercel.app`)
   - `FRONTEND_URL`: your Vercel domain
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`: `https://<your-render-service>.onrender.com/api/auth/google/callback`

### 2. Deploy Frontend on Vercel
1. In Vercel, import the same GitHub repository and set **Root Directory** to `frontend`.
2. Add Environment Variable:
   - `NEXT_PUBLIC_API_URL`: `https://<your-render-service>.onrender.com`
3. Deploy!
