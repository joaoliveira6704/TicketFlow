-- Events waiting to be published. Each row is written in the same transaction as
-- the order change it describes, so a crash or a broker outage never loses it.
CREATE TABLE IF NOT EXISTS outbox (
    id             BIGSERIAL PRIMARY KEY,
    message_id     UUID NOT NULL DEFAULT gen_random_uuid(),
    event_type     TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    data           JSONB NOT NULL,
    occurred_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Envelope id of every handled message, so a redelivered one is skipped.
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   UUID PRIMARY KEY,
    event_type   TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
