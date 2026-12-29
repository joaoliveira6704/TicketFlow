-- Users of TicketFlow. One role per user, so role is a column (no roles table).
-- Users are never deleted: they are deactivated (active = false), so the ids that
-- Orders and Tickets keep for them always point to a real row.

CREATE TABLE IF NOT EXISTS users (
    id            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    email         text         NOT NULL,
    password_hash text         NOT NULL,
    name          text         NOT NULL,
    role          text         NOT NULL DEFAULT 'customer'
                               CHECK (role IN ('customer', 'organizer', 'admin')),
    active        boolean      NOT NULL DEFAULT true,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    updated_at    timestamptz  NOT NULL DEFAULT now(),
    -- Emails are stored lowercase, so this also makes them unique ignoring case
    CONSTRAINT users_email_lowercase CHECK (email = lower(email)),
    CONSTRAINT users_email_unique UNIQUE (email)
);

CREATE INDEX IF NOT EXISTS users_role_idx ON users (role);
