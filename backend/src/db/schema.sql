-- TicketPulse Enterprise PostgreSQL Schema

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  google_id VARCHAR(128) UNIQUE,
  avatar_url TEXT,
  password_hash TEXT,
  is_verified BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_otps (
  email VARCHAR(254) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  password_hash TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS shows (
  id VARCHAR(80) PRIMARY KEY,
  slug VARCHAR(120) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  artist VARCHAR(120) NOT NULL,
  venue VARCHAR(160) NOT NULL,
  city VARCHAR(80) NOT NULL,
  event_date TIMESTAMPTZ NOT NULL,
  total_seats INT NOT NULL CHECK (total_seats > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seat_holds (
  id UUID PRIMARY KEY,
  show_id VARCHAR(80) NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL CHECK (status IN ('ACTIVE', 'CONFIRMING', 'COMPLETED', 'EXPIRED', 'RELEASED')),
  expires_at TIMESTAMPTZ NOT NULL,
  confirming_deadline TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_seat_holds_active_expiry
  ON seat_holds (expires_at)
  WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS seats (
  id BIGSERIAL PRIMARY KEY,
  show_id VARCHAR(80) NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
  section_code VARCHAR(16) NOT NULL,
  section_name VARCHAR(60) NOT NULL,
  tier VARCHAR(24) NOT NULL,
  row_label VARCHAR(8) NOT NULL,
  seat_number INT NOT NULL,
  price_inr INT NOT NULL CHECK (price_inr > 0),
  status VARCHAR(16) NOT NULL DEFAULT 'AVAILABLE'
    CHECK (status IN ('AVAILABLE', 'HELD', 'CONFIRMING', 'SOLD')),
  hold_id UUID REFERENCES seat_holds(id) ON DELETE SET NULL,
  hold_expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (show_id, section_code, row_label, seat_number)
);

CREATE INDEX IF NOT EXISTS idx_seats_show_section
  ON seats (show_id, section_code, id);

CREATE INDEX IF NOT EXISTS idx_seats_hold_id
  ON seats (hold_id)
  WHERE hold_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_seats_expired_holds
  ON seats (hold_expires_at)
  WHERE status = 'HELD';

CREATE TABLE IF NOT EXISTS hold_seats (
  hold_id UUID NOT NULL REFERENCES seat_holds(id) ON DELETE CASCADE,
  seat_id BIGINT NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
  PRIMARY KEY (hold_id, seat_id)
);

CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY,
  show_id VARCHAR(80) NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hold_id UUID NOT NULL UNIQUE REFERENCES seat_holds(id),
  total_amount_paise BIGINT NOT NULL CHECK (total_amount_paise > 0),
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  status VARCHAR(24) NOT NULL CHECK (
    status IN (
      'PENDING_AUTH',
      'AUTHORIZED',
      'CONFIRMED',
      'VOIDED',
      'REFUND_REQUIRED',
      'REFUNDED',
      'FAILED'
    )
  ),
  razorpay_order_id VARCHAR(80),
  razorpay_payment_id VARCHAR(80),
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Hard physical database invariant: a seat can NEVER appear in two confirmed bookings.
CREATE TABLE IF NOT EXISTS booked_seats (
  seat_id BIGINT PRIMARY KEY REFERENCES seats(id) ON DELETE RESTRICT,
  show_id VARCHAR(80) NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_orders (
  id UUID PRIMARY KEY,
  booking_id UUID REFERENCES bookings(id) ON DELETE CASCADE,
  hold_id UUID NOT NULL REFERENCES seat_holds(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  razorpay_order_id VARCHAR(80) NOT NULL UNIQUE,
  razorpay_payment_id VARCHAR(80) UNIQUE,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  method VARCHAR(32),
  status VARCHAR(24) NOT NULL CHECK (
    status IN ('CREATED', 'AUTHORIZED', 'CAPTURED', 'VOIDED', 'REFUNDED', 'FAILED')
  ),
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope VARCHAR(64) NOT NULL,
  key VARCHAR(128) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  status_code INT NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, key, user_id)
);

CREATE TABLE IF NOT EXISTS processed_webhooks (
  provider_event_id VARCHAR(128) PRIMARY KEY,
  event_type VARCHAR(64) NOT NULL,
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
