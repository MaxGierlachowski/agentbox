-- The team an entry belongs to: its admins see it under "Activity". Older entries stay internal.
ALTER TABLE audit_log ADD COLUMN team_id TEXT;
CREATE INDEX audit_log_team_idx ON audit_log (team_id, id);
