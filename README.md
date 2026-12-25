# TicketPulse — Concert Seat Booking

High-concurrency concert seat booking app built with **Next.js 15**, **Node.js + Express**, **PostgreSQL**, and **Redis**, featuring **Google OAuth**, an interactive **Canvas seat map**, and a **2-phase Fake Razorpay** checkout.

## Design Note (50,000 Seats & 500,000 Users in 10 Mins)

- **Virtual Waiting Room & Rate Limiter:** Redis `ZSET` queue (`waiting_room:<showId>`) admits users at a fixed rate with HMAC-signed tokens, paired with a Redis rate limiter (`429`) to absorb traffic spikes before PostgreSQL.
- **Redis-Cached Seat Map & SSE Updates:** Section counts and seat grids (20 sections × 2,500 seats = 50,000 seats) are cached in Redis and updated live via Server-Sent Events (`/api/shows/:id/stream`).
- **Atomic Seat Locking:** Holds run inside PostgreSQL transactions using `SELECT ... ORDER BY id ASC FOR UPDATE` + conditional `UPDATE`, backed by `booked_seats (seat_id PRIMARY KEY)` so a seat can never be sold twice.
- **Deadlock-Free Multi-Seat Holds:** Seat IDs are sorted ascending before locking in one ACID transaction—all seats are held or none, with zero deadlocks.
- **Expiry vs. Payment Race Protection:** Checkout moves unexpired holds from `HELD` → `CONFIRMING` with a grace deadline; lazy expiry reclaims lapsed holds immediately and a 5s sweeper cleans up expired `HELD` seats.
- **2-Phase Payment & Idempotency:** Authorize → Confirm Seat in DB → Capture (auto-void/refund on failure), with `Idempotency-Key` locks and deduplicated Razorpay webhooks (`processed_webhooks`).

## How We Solved Core Problems

- **No Double Selling:** Conditional atomic `UPDATE` + `booked_seats` primary key constraint (`holdService.ts`, `schema.sql`).
- **Expiry vs. Payment Race:** `ACTIVE → CONFIRMING → SOLD` state transition blocks the expiry sweeper during active payment (`paymentService.ts`).
- **Paid But No Seat:** 2-phase Authorize → DB Confirm → Capture flow automatically voids/refunds if DB confirmation fails (`paymentService.ts`).
- **Duplicate Requests & Webhooks:** `Idempotency-Key` middleware (Redis `NX` lock + PostgreSQL `idempotency_keys`) and `processed_webhooks` deduplication (`idempotency.ts`).
- **Multi-Seat Deadlocks:** Deterministic `ORDER BY id ASC` row locking inside a single transaction (`holdService.ts`).
- **Traffic Spikes:** Redis `ZSET` waiting room, Redis rate limiting, and Redis seat-map caching (`waitingRoom.ts`, `rateLimiter.ts`, `seatMapService.ts`).

## Key Features

- **Landing & Auth:** Minimal black header/footer, 4 live concert `.webp` cards with hover **Book Tickets**, short Toaster alerts, and **Continue with Google** modal (plus local dev User A / User B switcher).
- **Booking Floor:** Virtual waiting room gate, 20 stadium sections, HiDPI HTML5 `<canvas>` seat picker (`CanvasSeatGrid`), live hold countdown, and **Tickets** modal (`GET /api/bookings`).
- **Fake Razorpay Modal:** UPI/Card/Netbanking/Wallet tabs + built-in **Concurrency Test Mode** (double-click replay, 6s delay, auto-refund, capture-failure auto-void).

## Run Locally (No `.env` Required)

```bash
# Backend (http://localhost:4000 — uses embedded PGlite + Redis mock automatically)
cd backend && npm install && npm run dev

# Frontend (http://localhost:3000)
cd frontend && npm install && npm run dev
```

- **Docker (Real PostgreSQL + Redis):** `docker compose up --build`
- **Backend Tests (11 concurrency & payment tests):** `cd backend && npm test`

## Deploy (Render + Vercel)

- **Render (`render.yaml`):** Deploy as a **Blueprint** (API + Managed PostgreSQL + Managed Redis) and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `CORS_ORIGIN`, and `FRONTEND_URL`.
- **Vercel (`frontend/`):** Import repo with Root Directory `frontend` and set `NEXT_PUBLIC_API_URL` to your Render API URL.
