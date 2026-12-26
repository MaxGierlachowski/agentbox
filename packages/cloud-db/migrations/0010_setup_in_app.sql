-- The box reported that its setup runs in its app instead of the console.
ALTER TABLE boxes ADD COLUMN setup_in_app INTEGER NOT NULL DEFAULT 0;
