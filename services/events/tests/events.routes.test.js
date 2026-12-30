// Integration tests: real Express app + real Postgres.
import { pool } from '../src/config/db.js';
import {
  admin, api, as, createEvent, createVenue, customer, eventBody, organizer, OTHER_ORGANIZER, resetDatabase,
} from './helpers.js';

beforeEach(resetDatabase);
afterAll(() => pool.end());

test('health and correlation id', async () => {
  const res = await api().get('/health').set('X-Correlation-Id', 'abc');
  expect(res.status).toBe(200);
  expect(res.headers['x-correlation-id']).toBe('abc');
});

describe('venues', () => {
  test('only admins create venues', async () => {
    const body = { name: 'Hall', address: 'Main Street', city: 'Porto', capacity: 10 };
    expect((await api().post('/api/events/venues').send(body)).status).toBe(401);
    expect((await api().post('/api/events/venues').set(organizer).send(body)).status).toBe(403);
    const res = await api().post('/api/events/venues').set(admin).send(body);
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/events/venues/${res.body.id}`);
  });

  test('a venue in use cannot be deleted', async () => {
    const event = await createEvent();
    const res = await api().delete(`/api/events/venues/${event.venueId}`).set(admin);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VENUE_IN_USE');
  });
});

describe('events', () => {
  test('customers cannot create events', async () => {
    const venue = await createVenue();
    expect((await api().post('/api/events').set(customer).send(eventBody(venue.id))).status).toBe(403);
  });

  test('one active event per venue per day', async () => {
    const event = await createEvent();
    const res = await api().post('/api/events').set(organizer).send(eventBody(event.venueId));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VENUE_BOOKED');
  });

  test('drafts are hidden from everyone but their organizer', async () => {
    const draft = await createEvent({ publish: false });
    expect((await api().get(`/api/events/${draft.id}`)).status).toBe(404);
    expect((await api().get(`/api/events/${draft.id}`).set(as(OTHER_ORGANIZER, 'organizer'))).status).toBe(404);
    expect((await api().get(`/api/events/${draft.id}`).set(organizer)).status).toBe(200);
    expect((await api().get('/api/events')).body).toEqual([]);
  });

  test('other organizers cannot change an event', async () => {
    const event = await createEvent();
    const res = await api().patch(`/api/events/${event.id}`).set(as(OTHER_ORGANIZER, 'organizer'))
      .send({ title: 'Stolen event' });
    expect(res.status).toBe(403);
  });

  test('a cancelled event is final', async () => {
    const event = await createEvent();
    await api().patch(`/api/events/${event.id}`).set(organizer).send({ status: 'cancelled' });
    const res = await api().patch(`/api/events/${event.id}`).set(organizer).send({ title: 'New title' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EVENT_CLOSED');
  });
});
