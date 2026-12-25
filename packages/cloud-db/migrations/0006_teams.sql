-- A customer is a team: its owner is customers.user_id, everybody else is a member.
ALTER TABLE customers ADD COLUMN team_name TEXT;
-- The team a browser works in; NULL is the user's own.
ALTER TABLE sessions ADD COLUMN team_id TEXT;

CREATE TABLE team_members (
  customer_id TEXT NOT NULL REFERENCES customers (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (customer_id, user_id)
);
CREATE INDEX team_members_user_idx ON team_members (user_id);

-- Open invitations. They belong to an email address, so there is no secret link.
CREATE TABLE team_invites (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers (id),
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  invited_by TEXT NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX team_invites_email_idx ON team_invites (customer_id, email);
CREATE INDEX team_invites_address_idx ON team_invites (email);
