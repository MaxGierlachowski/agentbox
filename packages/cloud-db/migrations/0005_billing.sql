-- The state of a subscription now comes from Stripe itself on every event, not from the event order.
ALTER TABLE subscriptions DROP COLUMN last_event_at;
-- The trial reminder goes out once.
ALTER TABLE subscriptions ADD COLUMN reminded_at INTEGER;
-- One live subscription per box, also when two checkouts finish at the same time.
CREATE UNIQUE INDEX subscriptions_live_box_idx ON subscriptions (box_id)
  WHERE status IN ('trialing', 'active', 'past_due');

-- The open Stripe Checkout of a box, so it can be closed before another one or on deletion.
ALTER TABLE boxes ADD COLUMN checkout_session_id TEXT;
