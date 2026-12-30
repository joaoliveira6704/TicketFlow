-- Ticket types, seat reservations made by Orders, and the outbox for event.updated.

CREATE TABLE IF NOT EXISTS ticket_types (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  name             text NOT NULL,
  price            integer NOT NULL CHECK (price >= 0), -- cents, never a float for money
  capacity         integer NOT NULL CHECK (capacity > 0),
  available_seats  integer NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ticket_types_name_unique UNIQUE (event_id, name),
  -- Last line of defence against overselling, whatever the application does
  CONSTRAINT ticket_types_seats_check CHECK (available_seats BETWEEN 0 AND capacity)
);

-- One row per order. A released row also stands for "never reserve this order":
-- if a release arrives before its (delayed) reservation, the reservation is refused.
CREATE TABLE IF NOT EXISTS reservations (
  order_id    uuid PRIMARY KEY,
  event_id    uuid REFERENCES events (id) ON DELETE RESTRICT,
  user_id     uuid,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS reservations_active_event_idx ON reservations (event_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS reservation_items (
  order_id        uuid NOT NULL REFERENCES reservations (order_id) ON DELETE CASCADE,
  ticket_type_id  uuid NOT NULL REFERENCES ticket_types (id) ON DELETE RESTRICT,
  quantity        integer NOT NULL CHECK (quantity > 0),
  unit_price      integer NOT NULL CHECK (unit_price >= 0), -- price when the seats were reserved
  PRIMARY KEY (order_id, ticket_type_id)
);

CREATE INDEX IF NOT EXISTS reservation_items_ticket_type_idx ON reservation_items (ticket_type_id);

-- Messages saved in the same transaction as the change they announce
CREATE TABLE IF NOT EXISTS outbox (
  id              bigserial PRIMARY KEY,
  message_id      uuid NOT NULL DEFAULT gen_random_uuid(),
  event_type      text NOT NULL,
  correlation_id  text NOT NULL,
  data            jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
