-- Sign in moves to Logto (ADR 0019): passkeys, WebAuthn challenges and magic links go away.
DROP TABLE IF EXISTS passkeys;
DROP TABLE IF EXISTS webauthn_challenges;
DROP TABLE IF EXISTS login_tokens;

-- The Logto user id (ID token `sub`). Null for accounts made before Logto: the first Logto sign
-- in with the same verified email links them.
ALTER TABLE users ADD COLUMN logto_sub TEXT;
CREATE UNIQUE INDEX users_logto_sub_idx ON users (logto_sub);
-- `createdAt` of the newest Logto webhook applied (ms): older deliveries are skipped.
ALTER TABLE users ADD COLUMN logto_synced_at INTEGER;

-- OIDC sign in flows: 10 minutes, single use, bound to the browser that started them.
CREATE TABLE oidc_flows (
  state_hash TEXT PRIMARY KEY NOT NULL,
  binding_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  mode TEXT NOT NULL,
  next_path TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
