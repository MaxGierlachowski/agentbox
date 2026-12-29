-- The backend a box lives on. Every server so far that the fake provider did not make is on Proxmox.
-- NULL (no server yet) counts as the default backend.
ALTER TABLE boxes ADD COLUMN backend TEXT;
UPDATE boxes
  SET backend = CASE WHEN provider_server_id LIKE 'srv_%' THEN 'fake' ELSE 'proxmox' END
  WHERE provider_server_id IS NOT NULL;

-- Who may order boxes on another backend than the default one.
CREATE TABLE backend_access (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  backend TEXT NOT NULL,
  PRIMARY KEY (user_id, backend)
);
