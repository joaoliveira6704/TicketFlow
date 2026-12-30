-- Seats to give back to Events. A row is written before the seats are reserved
-- (due in a few minutes) and deleted when the order is saved, so a crash in
-- between never leaves seats taken by an order that does not exist. Cancelled and
-- expired orders add a row in the same transaction as their status change.
CREATE TABLE IF NOT EXISTS seat_releases (
    order_id       UUID PRIMARY KEY,
    correlation_id TEXT NOT NULL,
    release_after  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_seat_releases_release_after ON seat_releases (release_after);
