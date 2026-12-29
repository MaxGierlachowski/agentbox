-- What the next charge costs with a voucher, in euro cents. NULL: the normal price.
ALTER TABLE subscriptions ADD COLUMN next_charge_cents INTEGER;
