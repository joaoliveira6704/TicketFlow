DROP TABLE IF EXISTS cancelled_events;
ALTER TABLE orders DROP COLUMN IF EXISTS billing_tax_id;
ALTER TABLE orders DROP COLUMN IF EXISTS billing_name;
ALTER TABLE orders DROP COLUMN IF EXISTS cancel_until;
