# TicketPulse — High-Concurrency Concert Seat Booking

**TicketPulse** is an enterprise-grade, high-concurrency concert seat booking platform built with **Next.js 15**, **Node.js + Express**, **PostgreSQL**, and **Redis**, styled in a BookMyShow-inspired UI with **Google OAuth** authentication and a **2-phase Fake Razorpay** checkout flow.

When a popular concert goes live, hundreds of thousands of users arrive simultaneously competing for limited seats. TicketPulse enforces strict ACID invariants in PostgreSQL and traffic shaping in Redis so **no seat is ever sold twice** and **no user pays for a seat they do not receive**.

---

## Design Note (50,000 Seats & 500,000 Users in 10 Minutes)

- **Virtual Waiting Room & Rate Limiting Before Database Touch:** Incoming traffic (500,000 arrivals in 10 minutes) enters a **Redis Sorted Set (`ZSET`) Virtual Waiting Room** (`waiting_room:<showId>`) that admits users at a controlled rate (`WAITING_ROOM_ADMIT_PER_SEC`) via HMAC-signed `x-admission-token` passes, backed by a Redis sliding-bucket rate limiter (`429 Retry-After`) so burst spikes are shed at the cache layer.
- **Redis-Cached Seat Map & SSE Live Deltas:** Stadium section availability summaries and per-section seat grids (20 sections × 2,500 seats = 50,000 seats) are served from Redis caches (`seat_summary:<showId>`, `seat_section:<showId>:<sectionCode>`) and updated in real time over **Server-Sent Events (`GET /api/shows/:showId/stream`)** via Redis Pub/Sub—keeping read load off PostgreSQL.
- **Atomic Seat Locking + Physical Uniqueness Guard:** Every hold executes inside a PostgreSQL transaction using `SELECT ... ORDER BY id ASC FOR UPDATE` and a conditional `UPDATE ... WHERE status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at <= NOW())`, backed by a `booked_seats (seat_id PRIMARY KEY)` table that physically prevents double-selling at the database layer.
- **Deadlock-Free, All-or-Nothing Multi-Seat Holds:** Requested seat IDs are deduplicated and sorted in ascending canonical order before acquiring row locks inside a single transaction, eliminating circular lock waits (deadlocks); if any seat in a multi-seat selection is unavailable, the entire transaction rolls back cleanly.
- **Expiry vs. Payment Race State Machine (`HELD -> CONFIRMING -> SOLD`):** Initiating payment atomically transitions an unexpired hold to `CONFIRMING` with a short gateway grace deadline (`confirming_deadline`). Lazy expiry checks allow immediate reclamation of expired `HELD` seats, while a 5-second background sweeper cleans up lapsed holds without disturbing active `CONFIRMING` checkouts.
- **2-Phase Payment Safety & Idempotent Retries:** Checkout follows **Authorize → Confirm Seat in PostgreSQL → Capture**, automatically voiding authorization or issuing a refund if seat confirmation fails; `Idempotency-Key` middleware (Redis `NX` in-flight lock + `idempotency_keys`) and `processed_webhooks (provider_event_id PK)` eliminate duplicate charges from retries or repeated webhooks.

---

## How We Solved Each Core Problem

- **1. No Double Selling (Concurrent Clicks on the Same Seat)**
  - **Problem:** Dozens or thousands of users click the exact same seat at the exact same millisecond.
  - **Solution:** Implemented in [holdService.ts](backend/src/services/holdService.ts) and [schema.sql](backend/src/db/schema.sql). Every hold runs inside a PostgreSQL `withTransaction` block using `SELECT ... FOR UPDATE` + an atomic conditional `UPDATE` checking `status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at <= NOW())`. During payment confirmation, seats are inserted into `booked_seats` where `seat_id` is the `PRIMARY KEY`. Even under a 50-user simultaneous thundering herd, strictly **1** request succeeds (`201`) and **49** receive `409 Conflict`.

- **2. Expiry vs. Payment Race**
  - **Problem:** A user's 4-minute hold expires right as they submit payment or while the payment gateway is processing.
  - **Solution:** Implemented in [paymentService.ts](backend/src/services/paymentService.ts) and [holdService.ts](backend/src/services/holdService.ts). Before authorizing payment, the hold is locked (`FOR UPDATE`) and checked for expiration (`expires_at <= NOW()` → `410 Hold Expired` before touching funds). Valid holds move atomically from `ACTIVE` (`HELD`) into `CONFIRMING` with a `confirming_deadline`, protecting them from the 5-second background expiry sweeper while the gateway handshake completes.

- **3. Paid But No Seat**
  - **Problem:** A user's payment succeeds at the gateway, but seat confirmation fails in the database.
  - **Solution:** Modeled a strict **2-phase payment pipeline** in [paymentService.ts](backend/src/services/paymentService.ts):
    1. **Create Order** (`PENDING_AUTH`)
    2. **Authorize** funds (not captured yet)
    3. **Confirm Seat** in PostgreSQL (`CONFIRMED` + `booked_seats` insert)
    4. **Capture** funds only after DB confirmation commits
    - If step 3 fails (or capture fails in step 4), the service automatically **voids** the authorization or **refunds** the payment and restores the seats so no user is ever charged without receiving their tickets.

- **4. Duplicate Requests & Repeated Webhooks**
  - **Problem:** User double-clicks "Lock Seats" or "Pay", network retries fire, or Razorpay delivers the same webhook event multiple times.
  - **Solution:** Implemented in [idempotency.ts](backend/src/middleware/idempotency.ts) and `processRazorpayWebhook` in [paymentService.ts](backend/src/services/paymentService.ts).
    - Mutation routes (`POST /api/holds`, `POST /api/payments/razorpay/order`, `POST /api/payments/razorpay/authorize-and-confirm`) check `Idempotency-Key` with a Redis `NX` in-flight lock (serializing simultaneous double-clicks) and persist `(scope, key, user_id, request_hash, status_code, response_body)` in `idempotency_keys` (replaying with `X-Idempotent-Replay: true`, or rejecting mismatched payloads with `422`).
    - Webhook requests (`POST /api/payments/razorpay/webhook`) verify `X-Razorpay-Signature` (HMAC-SHA256) and deduplicate `provider_event_id` via `INSERT ... ON CONFLICT DO NOTHING` on `processed_webhooks`.

- **5. Multi-Seat Holds Without Deadlocks**
  - **Problem:** Request A locks `[Seat 1, Seat 2]` while Request B locks `[Seat 2, Seat 1]`, causing database deadlocks or partial seat holds.
  - **Solution:** `createSeatHold` in [holdService.ts](backend/src/services/holdService.ts) deduplicates and sorts all `seatIds` numerically ascending (`ORDER BY id ASC FOR UPDATE`) before acquiring locks. If any single seat in the batch is unavailable, the transaction rolls back—guaranteeing **all-or-nothing** holds with zero circular wait deadlocks.

- **6. Traffic Spikes (500k Users / 10 Mins)**
  - **Problem:** Massive traffic bursts overwhelm PostgreSQL connection pools during ticket drops.
  - **Solution:**
    - **Virtual Waiting Room** ([waitingRoom.ts](backend/src/middleware/waitingRoom.ts)): Redis `ZSET` queue issues signed `x-admission-token` passes at a bounded admission rate.
    - **Rate Limiter** ([rateLimiter.ts](backend/src/middleware/rateLimiter.ts)): Redis sliding-bucket limiter returning `X-RateLimit-*` and `429 Retry-After`.
    - **Cached Seat Map + SSE** ([seatMapService.ts](backend/src/services/seatMapService.ts)): Redis caches section summaries and seat maps with instant invalidation on mutations and live SSE push updates.

---

## Features

- **Clean Landing Page:** Black static header with centered `TicketPulse` title, hero banner, 4 featured live concert `.webp` cards with on-hover **Book Tickets** CTAs, mobile-responsive layout, and black static footer.
- **Direct Google Sign-In Modal & Toast Notifications:** Single-click **Continue with Google** modal (supports real Google OAuth 2.0 when keys are configured, plus zero-config dev Google sign-in locally) and concise top-aligned Toaster feedback.
- **Live Virtual Waiting Room & 20-Section Stadium Selector:** Automatic queue admission check and 20-section tier browser (`VIP`, `PLATINUM`, `GOLD`, `SILVER`) supporting up to **50,000 seats** per show.
- **BookMyShow-Style Canvas Seat Grid & Live Hold Timer:** High-FPS HTML5 `<canvas>` seat renderer (`CanvasSeatGrid`) handling 2,500+ seats per section smoothly with hover tooltips, up to 10-seat multi-select, real-time SSE updates, live countdown bar, and a **15s expiry demo** toggle.
- **My Tickets Modal & Multi-User Dev Switcher:** Users can view confirmed bookings (`GET /api/bookings`) from the header **Tickets** modal, and local dev mode includes a **User A / User B** switcher to test competing seat holds across two browser tabs.
- **Fake Razorpay Dummy Checkout Screen:** Authentic Razorpay-themed checkout modal (UPI, Card, Netbanking, Wallet) with a built-in **Concurrency & Race Test Mode** to simulate double-clicks, 6s network delays, paid-but-no-seat auto-refunds, and capture failures directly from the UI.
- **Zero-`.env` Local Mode + Production Ready:** Runs locally out of the box with embedded PostgreSQL WASM (`PGlite`, persisted in `backend/.pglite`) + `ioredis-mock`, and switches seamlessly to real **PostgreSQL (`pg.Pool`) + Redis (`ioredis`)** on Render or Docker.

---

## Tech Stack

- **Frontend:** Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, Lucide Icons (deployed on **Vercel**)
- **Backend:** Node.js, Express, TypeScript, Zod, JWT (deployed on **Render**)
- **Database:** PostgreSQL (`pg` raw parameterized SQL transactions + `PGlite` local embedded mode)
- **Cache & Queue:** Redis (`ioredis` + `ioredis-mock` local embedded mode)

---

## API Endpoints

- `GET /health` — Database & Redis health probe
- `GET /api/auth/providers` | `GET /api/auth/google` | `GET /api/auth/google/callback` | `POST /api/auth/google/demo` | `GET /api/auth/me`
- `POST /api/queue/:showId/join` | `GET /api/queue/:showId/status` | `GET /api/queue/:showId/verify-pass`
- `GET /api/shows` | `GET /api/shows/:showIdOrSlug` | `GET /api/shows/:showIdOrSlug/sections/:sectionCode` | `GET /api/shows/:showIdOrSlug/stream` (SSE)
- `POST /api/holds` | `GET /api/holds/:holdId` | `DELETE /api/holds/:holdId`
- `POST /api/payments/razorpay/order` | `POST /api/payments/razorpay/authorize-and-confirm` | `POST /api/payments/razorpay/webhook`
- `GET /api/bookings` — Authenticated user's confirmed/reversed bookings & seats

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

### Option A: Zero-Infra Local Dev (No `.env`, Docker, Postgres, or Redis Needed)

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
