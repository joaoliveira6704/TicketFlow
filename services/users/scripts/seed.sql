-- Demo users for local development and demos.
-- Fixed ids: the Events, Orders and Tickets seeds (and the Postman environments) reference them.
-- Safe to re-run: every row has a fixed id and inserts are skipped on conflict.
--
-- All three log in with the password: Password123!
--   customer@ticketflow.dev   00000000-0000-0000-0000-000000000001  (owns the seeded orders and tickets)
--   organizer@ticketflow.dev  33333333-3333-4333-8333-333333333333  (owns the seeded events)
--   admin@ticketflow.dev      44444444-4444-4444-8444-444444444444
--
-- The hash below is bcrypt (cost 10) of Password123!. Demo data only: never reuse it.

INSERT INTO users (id, email, password_hash, name, role)
VALUES
    ('00000000-0000-0000-0000-000000000001', 'customer@ticketflow.dev',
     '$2b$10$zAKnQqirHW31yZJCegTVr.6.GDEcxDHktxUhdKaV8u9ZNGqwXvF9O', 'Demo Customer', 'customer'),
    ('33333333-3333-4333-8333-333333333333', 'organizer@ticketflow.dev',
     '$2b$10$zAKnQqirHW31yZJCegTVr.6.GDEcxDHktxUhdKaV8u9ZNGqwXvF9O', 'Demo Organizer', 'organizer'),
    ('44444444-4444-4444-8444-444444444444', 'admin@ticketflow.dev',
     '$2b$10$zAKnQqirHW31yZJCegTVr.6.GDEcxDHktxUhdKaV8u9ZNGqwXvF9O', 'Demo Admin', 'admin')
ON CONFLICT (id) DO NOTHING;
