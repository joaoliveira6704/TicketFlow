-- Until when customers can cancel a paid order (RF12). NULL: until the event starts.
ALTER TABLE events ADD COLUMN IF NOT EXISTS cancel_until timestamptz;
