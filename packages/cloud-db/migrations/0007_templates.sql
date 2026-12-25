-- Box templates of a team; the ready made ones live in code.
CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers (id),
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX templates_customer_idx ON templates (customer_id);

-- The box keeps a copy of what it was ordered with.
ALTER TABLE boxes ADD COLUMN template TEXT;
