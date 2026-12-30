-- Demo events for local development and demos.
-- Fixed ids so the Orders and Tickets seeds reference events and ticket types that really exist.
-- Safe to re-run: inserts are skipped on conflict, and demo events whose date has
-- passed are moved to the future again, so an old database keeps working for demos.
--
-- Event 1: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa (Jazz Night)
--   General  bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb  25.00 EUR
--   VIP      dddddddd-dddd-dddd-dddd-dddddddddddd  40.00 EUR
-- Event 2: cccccccc-cccc-cccc-cccc-cccccccccccc (Comedy Gala)
--   General  eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee  20.00 EUR
--   Last seats ffffffff-ffff-ffff-ffff-ffffffffffff  5.00 EUR, 2 seats (to try SOLD_OUT)

BEGIN;

INSERT INTO venues (id, name, address, city, capacity) VALUES
    ('11111111-1111-4111-8111-111111111111', 'Coliseu dos Recreios',
     'Rua das Portas de Santo Antão 96', 'Lisboa', 4000),
    ('22222222-2222-4222-8222-222222222222', 'Altice Arena',
     'Rossio dos Olivais', 'Lisboa', 20000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO events (id, organizer_id, venue_id, title, description, category, starts_at, ends_at, status) VALUES
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333',
     '11111111-1111-4111-8111-111111111111', 'Jazz Night',
     'An evening of live jazz with local and international musicians.',
     'music', now() + interval '30 days', now() + interval '30 days' + interval '3 hours',
     'published'),

    ('cccccccc-cccc-cccc-cccc-cccccccccccc', '33333333-3333-4333-8333-333333333333',
     '22222222-2222-4222-8222-222222222222', 'Comedy Gala',
     'Stand-up comedy with the best comedians of the season.',
     'comedy', now() + interval '37 days', now() + interval '37 days' + interval '2 hours',
     'published')
ON CONFLICT DO NOTHING;

-- Demo events that already happened: move them forward (unless the venue is taken that day)
UPDATE events e
SET starts_at = now() + interval '30 days',
    ends_at = now() + interval '30 days' + (e.ends_at - e.starts_at),
    status = 'published',
    updated_at = now()
WHERE e.id IN ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'cccccccc-cccc-cccc-cccc-cccccccccccc')
  AND e.status IN ('published', 'finished')
  AND e.starts_at < now()
  AND NOT EXISTS (
    SELECT 1 FROM events o
    WHERE o.venue_id = e.venue_id AND o.id <> e.id AND o.status IN ('draft', 'published')
      AND o.event_date = ((now() + interval '30 days') AT TIME ZONE 'Europe/Lisbon')::date);

INSERT INTO ticket_types (id, event_id, name, price, capacity, available_seats)
SELECT t.id::uuid, t.event_id::uuid, t.name, t.price, t.capacity, t.capacity
FROM (VALUES
    ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'General', 2500, 500),
    ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'VIP', 4000, 50),
    ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'General', 2000, 1000),
    ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'Last seats', 500, 2)
) AS t (id, event_id, name, price, capacity)
WHERE EXISTS (SELECT 1 FROM events e WHERE e.id = t.event_id::uuid)
ON CONFLICT DO NOTHING;

-- Seats held by the seeded pending and confirmed orders (services/orders/scripts/seed.sql).
-- The seats are taken in the same statement, only for reservations inserted now.
WITH new_reservations AS (
    INSERT INTO reservations (order_id, event_id, user_id)
    SELECT r.order_id::uuid, r.event_id::uuid, '00000000-0000-0000-0000-000000000001'
    FROM (VALUES
        ('0a000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
        ('0a000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
        ('0a000000-0000-4000-8000-000000000005', 'cccccccc-cccc-cccc-cccc-cccccccccccc')
    ) AS r (order_id, event_id)
    WHERE EXISTS (SELECT 1 FROM events e WHERE e.id = r.event_id::uuid)
    ON CONFLICT DO NOTHING
    RETURNING order_id
), new_items AS (
    INSERT INTO reservation_items (order_id, ticket_type_id, quantity, unit_price)
    SELECT i.order_id::uuid, i.ticket_type_id::uuid, i.quantity, i.unit_price
    FROM (VALUES
        ('0a000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 2, 2500),
        ('0a000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 2, 2500),
        ('0a000000-0000-4000-8000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 1, 4000),
        ('0a000000-0000-4000-8000-000000000005', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 1, 2000)
    ) AS i (order_id, ticket_type_id, quantity, unit_price)
    JOIN new_reservations n ON n.order_id = i.order_id::uuid
    RETURNING ticket_type_id, quantity
)
UPDATE ticket_types t
SET available_seats = t.available_seats - taken.quantity
FROM (SELECT ticket_type_id, sum(quantity) AS quantity FROM new_items GROUP BY ticket_type_id) AS taken
WHERE t.id = taken.ticket_type_id;

COMMIT;
