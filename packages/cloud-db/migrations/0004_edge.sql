-- The box reported that it accepts the edge, so the panel can open it.
ALTER TABLE boxes ADD COLUMN edge_trusted INTEGER NOT NULL DEFAULT 0;
