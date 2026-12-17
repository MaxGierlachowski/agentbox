-- Agentbox Cloud initial schema. Applied by `wrangler d1 migrations apply agentbox-cloud`
-- in production and by `applyMigrations` (bun:sqlite) in tests and local dev.

CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user_idx ON passkeys (user_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  binding_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE webauthn_challenges (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  challenge TEXT NOT NULL,
  user_id TEXT,
  pending_email TEXT,
  pending_name TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  stripe_customer_id TEXT UNIQUE,
  trial_used INTEGER NOT NULL DEFAULT 0,
  card_fingerprint TEXT,
  abuse_flag INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  box_id TEXT,
  status TEXT NOT NULL,
  trial_end INTEGER,
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  status_changed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX subscriptions_customer_idx ON subscriptions (customer_id);
CREATE INDEX subscriptions_box_idx ON subscriptions (box_id);

CREATE TABLE boxes (
  id TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  org_id TEXT,
  name TEXT NOT NULL,
  location TEXT NOT NULL,
  size TEXT NOT NULL,
  state TEXT NOT NULL,
  desired_state TEXT NOT NULL,
  provider_server_id TEXT,
  image TEXT,
  version TEXT,
  endpoint_id TEXT,
  setup_claimed INTEGER NOT NULL DEFAULT 0,
  ai_connected INTEGER NOT NULL DEFAULT 0,
  onboarding_complete INTEGER NOT NULL DEFAULT 0,
  healthy INTEGER NOT NULL DEFAULT 0,
  callback_token_hash TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  state_changed_at INTEGER NOT NULL,
  ready_at INTEGER,
  last_seen_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX boxes_customer_idx ON boxes (customer_id);
CREATE UNIQUE INDEX boxes_name_live_idx ON boxes (name) WHERE deleted_at IS NULL;

CREATE TABLE box_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  box_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX box_events_box_idx ON box_events (box_id, at);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  box_id TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER,
  outcome TEXT
);
CREATE INDEX jobs_due_idx ON jobs (done_at, run_at);
CREATE INDEX jobs_box_idx ON jobs (box_id);

CREATE TABLE claim_tokens (
  jti TEXT PRIMARY KEY NOT NULL,
  box_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL,
  processed_at INTEGER NOT NULL
);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  at INTEGER NOT NULL,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE INDEX audit_log_user_idx ON audit_log (user_id);

CREATE TABLE system_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE fake_servers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  labels TEXT NOT NULL,
  location TEXT NOT NULL,
  server_type TEXT NOT NULL,
  power TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  power_changed_at INTEGER NOT NULL
);
