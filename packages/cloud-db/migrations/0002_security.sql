-- Stripe events can arrive out of order: remember the newest one applied per subscription.
ALTER TABLE subscriptions ADD COLUMN last_event_at INTEGER;

-- At most one open job per box, so overlapping reconciler runs cannot build two servers.
CREATE UNIQUE INDEX jobs_open_box_idx ON jobs (box_id) WHERE done_at IS NULL;
