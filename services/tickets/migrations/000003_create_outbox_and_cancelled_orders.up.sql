-- Events waiting to be published. Each row is written in the same transaction as
-- the tickets it announces, so a crash or a broker outage never loses it.
CREATE TABLE IF NOT EXISTS outbox (
    id             BIGSERIAL PRIMARY KEY,
    message_id     UUID NOT NULL DEFAULT gen_random_uuid(),
    event_type     TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    data           JSONB NOT NULL,
    occurred_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Orders that were cancelled. order.cancelled can be handled before the
-- order.confirmed of the same order, which must then issue no tickets.
CREATE TABLE IF NOT EXISTS cancelled_orders (
    order_id     UUID PRIMARY KEY,
    cancelled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
