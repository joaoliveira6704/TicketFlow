import request from 'supertest';
import app from '../src/app.js';
import { pool } from '../src/config/db.js';
import { runMigrations } from '../src/db/migrate.js';

export const ORGANIZER = '33333333-3333-4333-8333-333333333333';
export const OTHER_ORGANIZER = '33333333-3333-4333-8333-333333333334';
export const ADMIN = '44444444-4444-4444-8444-444444444444';
export const CUSTOMER = '00000000-0000-4000-8000-000000000001';

/** The headers Traefik sets after checking the JWT. */
export const as = (id, role) => ({ 'X-User-Id': id, 'X-User-Role': role });
export const admin = as(ADMIN, 'admin');
export const organizer = as(ORGANIZER, 'organizer');
export const customer = as(CUSTOMER, 'customer');

export const api = () => request(app);

export async function resetDatabase() {
  await runMigrations();
  await pool.query('TRUNCATE venues, events, ticket_types, reservations, reservation_items, outbox CASCADE');
}

const DAY = 24 * 60 * 60 * 1000;

export function eventBody(venueId, overrides = {}) {
  const startsAt = new Date(Date.now() + 30 * DAY);
  return {
    venueId,
    title: 'Jazz Night',
    description: 'An evening of live jazz.',
    category: 'music',
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

export async function createVenue(capacity = 100) {
  const res = await api().post('/api/events/venues').set(admin)
    .send({ name: 'Test Hall', address: 'Main Street 1', city: 'Porto', capacity });
  expect(res.status).toBe(201);
  return res.body;
}

export async function createEvent({ publish = true, venueCapacity } = {}) {
  const venue = await createVenue(venueCapacity);
  const created = await api().post('/api/events').set(organizer).send(eventBody(venue.id));
  expect(created.status).toBe(201);
  if (!publish) return created.body;
  const published = await api().patch(`/api/events/${created.body.id}`).set(organizer).send({ status: 'published' });
  expect(published.status).toBe(200);
  return published.body;
}

export async function createTicketType(eventId, overrides = {}) {
  const res = await api().post(`/api/events/${eventId}/ticket-types`).set(organizer)
    .send({ name: 'General', price: 2500, capacity: 10, ...overrides });
  expect(res.status).toBe(201);
  return res.body;
}

export const availableSeats = async (id) => (
  (await pool.query('SELECT available_seats FROM ticket_types WHERE id = $1', [id])).rows[0].available_seats
);
