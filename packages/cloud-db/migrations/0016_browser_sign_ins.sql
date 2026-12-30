-- Apps that wait for somebody to confirm their sign in in the browser.
CREATE TABLE browser_sign_ins (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  challenge TEXT NOT NULL,
  device TEXT NOT NULL,
  wrong_codes INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,
  expires_at INTEGER NOT NULL
);
