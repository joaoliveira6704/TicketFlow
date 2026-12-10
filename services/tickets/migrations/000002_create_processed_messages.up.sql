-- Dedupe store for idempotent RabbitMQ consumers: the envelope id of every
-- handled message is recorded here so a redelivered message is skipped.
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   UUID PRIMARY KEY,
    event_type   TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
