-- Demo events for local development and demos.
-- Fixed ids so the Orders and Tickets seeds reference events that really exist.
-- Safe to re-run: every row has a fixed id and inserts are skipped on conflict.
--
-- Event 1: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa (Jazz Night)
-- Event 2: cccccccc-cccc-cccc-cccc-cccccccccccc (Comedy Gala)
--
-- The events are "published" and dated in the future so the public search
-- returns them and the finish job does not hide them immediately.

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
     'music', now() + interval '7 days', now() + interval '7 days' + interval '3 hours',
     'published'),

    ('cccccccc-cccc-cccc-cccc-cccccccccccc', '33333333-3333-4333-8333-333333333333',
     '22222222-2222-4222-8222-222222222222', 'Comedy Gala',
     'Stand-up comedy with the best comedians of the season.',
     'comedy', now() + interval '14 days', now() + interval '14 days' + interval '2 hours',
     'published')
ON CONFLICT DO NOTHING;

COMMIT;
