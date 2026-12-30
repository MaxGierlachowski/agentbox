-- Who may use the relay next to the boxes themselves: their devices and the edge, by iroh endpoint id.
CREATE TABLE relay_endpoints (
  endpoint_id TEXT NOT NULL,
  box_id TEXT NOT NULL REFERENCES boxes (id) ON DELETE CASCADE,
  PRIMARY KEY (endpoint_id, box_id)
);
CREATE INDEX relay_endpoints_box_idx ON relay_endpoints (box_id);
CREATE INDEX boxes_endpoint_idx ON boxes (endpoint_id);

-- Until when somebody pairs a new device with the box, whose endpoint id nobody knows yet.
ALTER TABLE boxes ADD COLUMN pairing_until INTEGER;
