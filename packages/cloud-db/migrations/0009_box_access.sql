-- Members who may use the box, as JSON; empty for everybody in the team. Admins always may.
ALTER TABLE boxes ADD COLUMN access TEXT;
