CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS orders (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL,
    event_id   UUID NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending',
    total      BIGINT NOT NULL CHECK (total >= 0),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT orders_status_check CHECK (status IN ('pending', 'confirmed', 'cancelled', 'expired'))
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id  ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_event_id ON orders (event_id);

-- The expiry worker only scans pending reservations, so keep that index small.
CREATE INDEX IF NOT EXISTS idx_orders_pending_expires_at
    ON orders (expires_at)
    WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS order_items (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id       UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    ticket_type_id UUID NOT NULL,
    quantity       INT NOT NULL CHECK (quantity > 0),
    unit_price     BIGINT NOT NULL CHECK (unit_price >= 0),
    CONSTRAINT order_items_order_ticket_type_unique UNIQUE (order_id, ticket_type_id)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items (order_id);
