-- One consent at Google per row: 10 minutes, collected once by the box that asked for it.
CREATE TABLE google_requests (
  id TEXT PRIMARY KEY,
  box_id TEXT NOT NULL REFERENCES boxes(id),
  service TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  state_hash TEXT UNIQUE,
  session_id TEXT,
  code TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
