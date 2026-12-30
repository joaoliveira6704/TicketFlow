// Ticket types, the internal reservation API used by Orders, and event.updated.
import { randomUUID } from 'node:crypto';
import { pool } from '../src/config/db.js';
import { publishPending } from '../src/models/outbox.model.js';
import {
  api, as, availableSeats, createEvent, createTicketType, CUSTOMER, customer, organizer, OTHER_ORGANIZER, resetDatabase,
} from './helpers.js';

beforeEach(resetDatabase);
afterAll(() => pool.end());

const reserve = (eventId, items, orderId = randomUUID(), userId = CUSTOMER) => (
  api().post('/internal/reservations').send({ orderId, eventId, userId, items })
);
const release = (orderId) => api().delete(`/internal/reservations/${orderId}`);

describe('ticket types', () => {
  test('CRUD by the organizer, read by anyone', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id);
    expect(type).toMatchObject({ name: 'General', price: 2500, capacity: 10, availableSeats: 10 });

    const url = `/api/events/${event.id}/ticket-types/${type.id}`;
    expect((await api().get(url)).body).toEqual(type);
    expect((await api().get(`/api/events/${event.id}/ticket-types`)).body).toHaveLength(1);
    expect((await api().patch(url).set(organizer).send({ price: 3000, capacity: 20 })).body)
      .toMatchObject({ price: 3000, capacity: 20, availableSeats: 20 });
    expect((await api().delete(url).set(organizer)).status).toBe(204);
    expect((await api().get(url)).status).toBe(404);
  });

  test('others cannot write', async () => {
    const event = await createEvent();
    const url = `/api/events/${event.id}/ticket-types`;
    const body = { name: 'VIP', price: 1, capacity: 1 };
    expect((await api().post(url).send(body)).status).toBe(401);
    expect((await api().post(url).set(customer).send(body)).status).toBe(403);
    expect((await api().post(url).set(as(OTHER_ORGANIZER, 'organizer')).send(body)).status).toBe(403);
  });

  test('refuses floats, duplicate names and more seats than the venue has', async () => {
    const event = await createEvent({ venueCapacity: 100 });
    await createTicketType(event.id, { capacity: 60 });
    const post = (body) => api().post(`/api/events/${event.id}/ticket-types`).set(organizer).send(body);
    expect((await post({ name: 'VIP', price: 9.99, capacity: 1 })).status).toBe(400);
    expect((await post({ name: 'General', price: 1, capacity: 1 })).body.error.code).toBe('TICKET_TYPE_EXISTS');
    expect((await post({ name: 'VIP', price: 1, capacity: 41 })).body.error)
      .toMatchObject({ code: 'VENUE_CAPACITY_EXCEEDED', details: { freeSeats: 40 } });
  });

  test('capacity cannot go below the reserved seats, and used types cannot be deleted', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id);
    await reserve(event.id, [{ ticketTypeId: type.id, quantity: 4 }]);
    const url = `/api/events/${event.id}/ticket-types/${type.id}`;
    expect((await api().patch(url).set(organizer).send({ capacity: 3 })).body.error.code).toBe('CAPACITY_BELOW_RESERVED');
    expect((await api().patch(url).set(organizer).send({ capacity: 4 })).body.availableSeats).toBe(0);
    expect((await api().delete(url).set(organizer)).body.error.code).toBe('TICKET_TYPE_IN_USE');
  });
});

describe('reservations', () => {
  test('takes seats, returns the price, and gives the seats back once', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id);
    const orderId = randomUUID();
    const items = [{ ticketTypeId: type.id, quantity: 3 }];

    const first = await reserve(event.id, items, orderId);
    expect(first.status).toBe(201);
    expect(first.body.items).toEqual([{ ticketTypeId: type.id, quantity: 3, unitPrice: 2500 }]);
    // Repeating the same order takes nothing more
    expect((await reserve(event.id, items, orderId)).body).toEqual(first.body);
    expect(await availableSeats(type.id)).toBe(7);

    expect((await release(orderId)).status).toBe(204);
    expect((await release(orderId)).status).toBe(204);
    expect(await availableSeats(type.id)).toBe(10);
  });

  test('a release that arrives first blocks the late reservation', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id);
    const orderId = randomUUID();
    await release(orderId);
    const res = await reserve(event.id, [{ ticketTypeId: type.id, quantity: 1 }], orderId);
    expect(res.body.error.code).toBe('ORDER_RELEASED');
    expect(await availableSeats(type.id)).toBe(10);
  });

  test('is all or nothing', async () => {
    const event = await createEvent();
    const big = await createTicketType(event.id);
    const small = await createTicketType(event.id, { name: 'VIP', capacity: 1 });
    const res = await reserve(event.id, [
      { ticketTypeId: big.id, quantity: 2 }, { ticketTypeId: small.id, quantity: 2 },
    ]);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'SOLD_OUT', details: { ticketTypeId: small.id } });
    expect(await availableSeats(big.id)).toBe(10);
  });

  test('refuses drafts and unknown ticket types', async () => {
    const draft = await createEvent({ publish: false });
    const type = await createTicketType(draft.id);
    expect((await reserve(draft.id, [{ ticketTypeId: type.id, quantity: 1 }])).body.error.code).toBe('EVENT_NOT_ON_SALE');
    await api().patch(`/api/events/${draft.id}`).set(organizer).send({ status: 'published' });
    expect((await reserve(draft.id, [{ ticketTypeId: randomUUID(), quantity: 1 }])).status).toBe(404);
  });

  test('never oversells under concurrency', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id, { capacity: 10 });
    const results = await Promise.all(
      Array.from({ length: 40 }, () => reserve(event.id, [{ ticketTypeId: type.id, quantity: 1 }])),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.body.error?.code === 'SOLD_OUT')).toHaveLength(30);
    expect(await availableSeats(type.id)).toBe(0);
  });
});

describe('event.updated', () => {
  test('cancelling tells the customers who hold seats, once each', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id);
    const gone = randomUUID();
    const items = [{ ticketTypeId: type.id, quantity: 1 }];
    await reserve(event.id, items);
    await reserve(event.id, items);
    await reserve(event.id, items, gone, randomUUID());
    await release(gone);

    // Dates are locked once seats are taken
    const moved = await api().patch(`/api/events/${event.id}`).set(organizer)
      .send({ endsAt: new Date(Date.now() + 40 * 86400000).toISOString() });
    expect(moved.body.error.code).toBe('EVENT_HAS_SALES');

    await api().patch(`/api/events/${event.id}`).set(organizer).set('X-Correlation-Id', 'corr-1')
      .send({ status: 'cancelled' });

    const messages = [];
    await publishPending(async (message) => { messages.push(message); });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'event.updated',
      correlationId: 'corr-1',
      data: { eventId: event.id, name: 'Jazz Night', status: 'cancelled', userIds: [CUSTOMER] },
    });
    // Published messages leave the outbox; failed ones stay
    expect(await publishPending(async () => {})).toEqual({ published: 0, failure: null });
  });

  test('a message that could not be published stays saved', async () => {
    const event = await createEvent();
    await api().patch(`/api/events/${event.id}`).set(organizer).send({ status: 'cancelled' });
    const { published, failure } = await publishPending(async () => { throw new Error('broker down'); });
    expect(published).toBe(0);
    expect(failure.message).toBe('broker down');
    expect((await publishPending(async () => {})).published).toBe(1);
  });
});

describe('cancellation deadline', () => {
  test('defaults to the start, and reservations return the one set by the organizer', async () => {
    const event = await createEvent();
    const type = await createTicketType(event.id);
    const items = [{ ticketTypeId: type.id, quantity: 1 }];
    expect(event.cancelUntil).toBeNull();
    expect((await reserve(event.id, items)).body.cancelUntil).toBe(event.startsAt);

    const patch = (cancelUntil) => api().patch(`/api/events/${event.id}`).set(organizer).send({ cancelUntil });
    const cancelUntil = new Date(new Date(event.startsAt).getTime() - 48 * 3600 * 1000).toISOString();
    expect((await patch(cancelUntil)).body.cancelUntil).toBe(cancelUntil); // allowed with sales
    expect((await reserve(event.id, items)).body.cancelUntil).toBe(cancelUntil);

    const late = new Date(new Date(event.startsAt).getTime() + 1000).toISOString();
    expect((await patch(late)).body.error.code).toBe('INVALID_DATES');
    expect((await patch(null)).body.cancelUntil).toBeNull();
  });
});
