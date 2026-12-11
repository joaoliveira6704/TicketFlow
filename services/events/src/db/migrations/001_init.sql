-- Events service: venues and events

CREATE TABLE IF NOT EXISTS venues (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  address     text NOT NULL,
  city        text NOT NULL,
  capacity    integer NOT NULL CHECK (capacity > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id  uuid NOT NULL,
  venue_id      uuid NOT NULL REFERENCES venues (id) ON DELETE RESTRICT,
  title         text NOT NULL,
  description   text NOT NULL,
  category      text NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  -- the calendar day the event occupies at its venue (Lisbon time)
  event_date    date GENERATED ALWAYS AS ((starts_at AT TIME ZONE 'Europe/Lisbon')::date) STORED,
  status        text NOT NULL DEFAULT 'draft',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT events_dates_check CHECK (ends_at > starts_at),
  CONSTRAINT events_status_check CHECK (status IN ('draft', 'published', 'finished', 'cancelled')),
  -- keep in sync with src/constants/eventCategories.js
  CONSTRAINT events_category_check CHECK (category IN (
    'music', 'comedy', 'theatre', 'dance', 'circus', 'gallery', 'rally',
    'sports', 'festival', 'conference', 'cinema', 'family', 'other'
  ))
);

-- One active (draft or published) event per venue per day.
-- Guarantees no double booking even when several replicas create events at the same time.
CREATE UNIQUE INDEX IF NOT EXISTS events_one_per_venue_per_day
  ON events (venue_id, event_date)
  WHERE status IN ('draft', 'published');

CREATE INDEX IF NOT EXISTS events_status_ends_at_idx ON events (status, ends_at);
CREATE INDEX IF NOT EXISTS events_starts_at_idx ON events (starts_at);
CREATE INDEX IF NOT EXISTS events_venue_id_idx ON events (venue_id);
