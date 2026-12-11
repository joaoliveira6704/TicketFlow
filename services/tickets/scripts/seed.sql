-- Demo tickets for local development and demos.
-- They belong to the confirmed seeded order (0a000000-0000-4000-8000-000000000002)
-- and reference the seeded event aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.
-- Safe to re-run: every row has a fixed id/code, so inserts are skipped on conflict.
--
-- Customer user: 00000000-0000-0000-0000-000000000001
-- Order: 0a000000-0000-4000-8000-000000000002 (confirmed)
-- Event: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa

BEGIN;

INSERT INTO tickets (id, code, order_id, user_id, event_id, ticket_type_id, status) VALUES
    ('0c000000-0000-4000-8000-000000000001', 'TF-DEMO-0001',
     '0a000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000001',
     'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'valid'),

    ('0c000000-0000-4000-8000-000000000002', 'TF-DEMO-0002',
     '0a000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000001',
     'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'valid'),

    ('0c000000-0000-4000-8000-000000000003', 'TF-DEMO-0003',
     '0a000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000001',
     'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'valid')
ON CONFLICT DO NOTHING;

COMMIT;
