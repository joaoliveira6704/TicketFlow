CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS tickets (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code           TEXT NOT NULL,
    order_id       UUID NOT NULL,
    user_id        UUID NOT NULL,
    event_id       UUID NOT NULL,
    ticket_type_id UUID NOT NULL,
    status         TEXT NOT NULL DEFAULT 'valid',
    used_at        TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT tickets_code_unique UNIQUE (code),
    CONSTRAINT tickets_status_check CHECK (status IN ('valid', 'used', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_tickets_user_id  ON tickets (user_id);
CREATE INDEX IF NOT EXISTS idx_tickets_order_id ON tickets (order_id);
CREATE INDEX IF NOT EXISTS idx_tickets_event_id ON tickets (event_id);
