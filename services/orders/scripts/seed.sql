-- Demo orders for local development and demos.
-- Safe to re-run: every row has a fixed id, so inserts are skipped on conflict.
-- Customer user: 00000000-0000-0000-0000-000000000001
-- Event 1: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa (Jazz Night, seeded by Events)
-- Event 2: cccccccc-cccc-cccc-cccc-cccccccccccc (Comedy Gala, seeded by Events)
-- Ticket types and prices match the Events seed, which also holds the seats of the
-- pending and confirmed orders below.

BEGIN;

INSERT INTO orders (id, user_id, event_id, status, total, expires_at, created_at, updated_at) VALUES
    ('0a000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000001',
     'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'pending', 5000,
     now() + interval '10 minutes', now() - interval '1 minute', now() - interval '1 minute'),

    ('0a000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000001',
     'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'confirmed', 9000,
     now() - interval '2 days' + interval '10 minutes', now() - interval '2 days', now() - interval '2 days' + interval '7 minutes'),

    ('0a000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000001',
     'cccccccc-cccc-cccc-cccc-cccccccccccc', 'cancelled', 4000,
     now() - interval '1 day' + interval '10 minutes', now() - interval '1 day', now() - interval '1 day' + interval '3 minutes'),

    ('0a000000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000001',
     'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'expired', 4000,
     now() - interval '3 days' + interval '10 minutes', now() - interval '3 days', now() - interval '2 days' - interval '23 hours' + interval '50 minutes'),

    ('0a000000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000001',
     'cccccccc-cccc-cccc-cccc-cccccccccccc', 'pending', 2000,
     now() + interval '10 minutes', now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO order_items (id, order_id, ticket_type_id, quantity, unit_price) VALUES
    ('0b000000-0000-4000-8000-000000000001', '0a000000-0000-4000-8000-000000000001',
     'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 2, 2500),

    ('0b000000-0000-4000-8000-000000000002', '0a000000-0000-4000-8000-000000000002',
     'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 2, 2500),
    ('0b000000-0000-4000-8000-000000000003', '0a000000-0000-4000-8000-000000000002',
     'dddddddd-dddd-dddd-dddd-dddddddddddd', 1, 4000),

    ('0b000000-0000-4000-8000-000000000004', '0a000000-0000-4000-8000-000000000003',
     'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 2, 2000),

    ('0b000000-0000-4000-8000-000000000005', '0a000000-0000-4000-8000-000000000004',
     'dddddddd-dddd-dddd-dddd-dddddddddddd', 1, 4000),

    ('0b000000-0000-4000-8000-000000000006', '0a000000-0000-4000-8000-000000000005',
     'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 1, 2000)
ON CONFLICT DO NOTHING;

COMMIT;
