-- cancel_until: until when a paid order can be cancelled (RF12), copied from Events when the
-- seats are reserved, so a later change by the organizer does not affect it. NULL: no limit.
-- billing_*: invoice details the customer can fill in or correct later.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_until   TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS billing_name   TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS billing_tax_id TEXT;

-- Events that were cancelled. An order whose seats were reserved just before the
-- cancellation, but saved after it, must be refused.
CREATE TABLE IF NOT EXISTS cancelled_events (
    event_id     UUID PRIMARY KEY,
    cancelled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
