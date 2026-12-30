-- The box reported that it mirrors the team and has rights per person.
ALTER TABLE boxes ADD COLUMN members_in_box INTEGER NOT NULL DEFAULT 0;
