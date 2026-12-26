// RailSetu database schema (PostgreSQL 14+).
// Table names are written as ~name; the loader replaces that with "<schema>"."name",
// which lets tests and the Test Lab run the same schema in isolated namespaces.
// Every statement is idempotent, so setup can run on every deploy.
// Kept as a JS module so serverless bundling always includes it.
export default /* sql */ `
CREATE TABLE IF NOT EXISTS ~users (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  phone         text NOT NULL DEFAULT '',
  role          text NOT NULL DEFAULT 'passenger' CHECK (role IN ('passenger', 'admin')),
  password_hash text NOT NULL,
  disabled      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Only the SHA-256 of a session token is stored: a database leak exposes no usable sessions.
CREATE TABLE IF NOT EXISTS ~sessions (
  token_hash text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES ~users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON ~sessions (expires_at);

-- One row per train run and class. It is the unit of locking (SELECT ... FOR UPDATE) and
-- carries the version used by optimistic concurrency control and by live-update polling.
CREATE TABLE IF NOT EXISTS ~inventory (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_no text NOT NULL,
  run_date date NOT NULL,              -- date the train leaves its origin
  cls      text NOT NULL,
  version  bigint NOT NULL DEFAULT 0,
  UNIQUE (train_no, run_date, cls)
);

CREATE TABLE IF NOT EXISTS ~holds (
  id            text PRIMARY KEY,
  user_id       text NOT NULL REFERENCES ~users,
  inv_id        bigint NOT NULL REFERENCES ~inventory,
  status        text NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD', 'CONSUMED', 'EXPIRED', 'RELEASED')),
  waitlist      boolean NOT NULL DEFAULT false,
  journey       jsonb NOT NULL,        -- immutable snapshot: train, stations, times, class, quota
  passengers    jsonb NOT NULL,        -- [{name, age, gender, pref, seat}]
  fare          jsonb NOT NULL,        -- {per: {...}, count, total}
  contact_phone text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at    timestamptz NOT NULL,
  ended_at      timestamptz
);
CREATE INDEX IF NOT EXISTS holds_active ON ~holds (inv_id, expires_at) WHERE status = 'HELD';
CREATE INDEX IF NOT EXISTS holds_user ON ~holds (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ~bookings (
  pnr           text PRIMARY KEY CHECK (pnr ~ '^[0-9]{10}$'),
  hold_id       text NOT NULL UNIQUE REFERENCES ~holds,   -- a hold can become at most one booking
  user_id       text NOT NULL REFERENCES ~users,
  inv_id        bigint NOT NULL REFERENCES ~inventory,
  payment_id    text NOT NULL UNIQUE,                     -- a payment can fund at most one booking
  journey       jsonb NOT NULL,
  fare          jsonb NOT NULL,
  from_idx      int NOT NULL,
  to_idx        int NOT NULL,
  departs_at    timestamptz NOT NULL,
  contact_phone text NOT NULL DEFAULT '',
  via           text NOT NULL CHECK (via IN ('client', 'reconciler')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (from_idx < to_idx)
);
CREATE INDEX IF NOT EXISTS bookings_user ON ~bookings (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bookings_departs ON ~bookings (departs_at);

CREATE SEQUENCE IF NOT EXISTS ~waitlist_seq;

CREATE TABLE IF NOT EXISTS ~booking_passengers (
  pnr       text NOT NULL REFERENCES ~bookings ON DELETE CASCADE,
  idx       int NOT NULL,
  inv_id    bigint NOT NULL REFERENCES ~inventory,
  name      text NOT NULL,
  age       int NOT NULL CHECK (age BETWEEN 5 AND 120),
  gender    text NOT NULL CHECK (gender IN ('M', 'F', 'T')),
  pref      text NOT NULL DEFAULT 'NP',
  status    text NOT NULL CHECK (status IN ('CNF', 'WL', 'CAN')),
  seat_id   text,
  booked_as text NOT NULL,
  wl_seq    bigint,                    -- queue order; never changes once assigned
  PRIMARY KEY (pnr, idx),
  CHECK (status <> 'CNF' OR seat_id IS NOT NULL),
  CHECK (status <> 'WL' OR (seat_id IS NULL AND wl_seq IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS waitlist_queue ON ~booking_passengers (inv_id, wl_seq) WHERE status = 'WL';

-- Who occupies which berth over which part of the route. "segment" is a half-open range of
-- stop indexes, so a berth is free again from the stop where its passenger alights.
-- The EXCLUDE constraint is the final guarantee against double booking: PostgreSQL itself
-- rejects two overlapping rows for the same berth, whatever the application does.
CREATE TABLE IF NOT EXISTS ~seat_allocations (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inv_id     bigint NOT NULL REFERENCES ~inventory,
  seat_id    text NOT NULL,
  segment    int4range NOT NULL CHECK (NOT isempty(segment)),
  kind       text NOT NULL CHECK (kind IN ('HOLD', 'BOOKED')),
  hold_id    text REFERENCES ~holds,
  pnr        text REFERENCES ~bookings,
  pax_idx    int NOT NULL,
  expires_at timestamptz,
  CHECK ((kind = 'HOLD') = (expires_at IS NOT NULL)),
  CHECK (kind <> 'HOLD' OR hold_id IS NOT NULL),
  CHECK ((kind = 'BOOKED') = (pnr IS NOT NULL)),
  CONSTRAINT no_double_booking EXCLUDE USING gist (inv_id WITH =, seat_id WITH =, segment WITH &&)
);
CREATE INDEX IF NOT EXISTS allocations_hold ON ~seat_allocations (hold_id);
CREATE UNIQUE INDEX IF NOT EXISTS allocations_passenger ON ~seat_allocations (pnr, pax_idx) WHERE pnr IS NOT NULL;

CREATE TABLE IF NOT EXISTS ~payments (
  id            text PRIMARY KEY,
  hold_id       text NOT NULL REFERENCES ~holds,
  user_id       text NOT NULL REFERENCES ~users,
  amount        int NOT NULL CHECK (amount > 0),
  method        text NOT NULL,
  status        text NOT NULL DEFAULT 'INITIATED'
                CHECK (status IN ('INITIATED', 'PENDING', 'CAPTURED', 'FAILED', 'REFUNDED')),
  pnr           text REFERENCES ~bookings,
  settles_at    timestamptz,           -- simulated late settlement after a gateway timeout
  captured_at   timestamptz,
  refunded_at   timestamptz,
  refund_reason text,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- A hold has at most one live payment, so a passenger can never be charged twice for it.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_live ON ~payments (hold_id)
  WHERE status IN ('INITIATED', 'PENDING', 'CAPTURED');
CREATE INDEX IF NOT EXISTS payments_user ON ~payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_unsettled ON ~payments (status)
  WHERE pnr IS NULL AND status IN ('PENDING', 'CAPTURED');

CREATE TABLE IF NOT EXISTS ~refunds (
  id         text PRIMARY KEY,
  pnr        text NOT NULL REFERENCES ~bookings,
  amount     int NOT NULL CHECK (amount >= 0),
  passengers int[] NOT NULL,
  issued_by  text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS refunds_pnr ON ~refunds (pnr);

CREATE TABLE IF NOT EXISTS ~booking_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pnr        text NOT NULL REFERENCES ~bookings,
  event      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS booking_events_pnr ON ~booking_events (pnr);

-- Written in the same transaction as the work it protects: a duplicate request blocks on the
-- primary key until the first commits, then replays its response. A crash rolls both back.
CREATE TABLE IF NOT EXISTS ~idempotency_keys (
  user_id      text NOT NULL REFERENCES ~users,
  operation    text NOT NULL,
  key          text NOT NULL,
  request_hash text NOT NULL,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation, key)
);
CREATE INDEX IF NOT EXISTS idempotency_age ON ~idempotency_keys (created_at);

-- Shared by all server instances (serverless functions have no common memory).
CREATE TABLE IF NOT EXISTS ~rate_limits (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  hits         int NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE IF NOT EXISTS ~audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor      text NOT NULL,
  action     text NOT NULL,
  detail     text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS ~settings (
  id     boolean PRIMARY KEY DEFAULT true CHECK (id),
  config jsonb NOT NULL DEFAULT '{}'
);
`;
