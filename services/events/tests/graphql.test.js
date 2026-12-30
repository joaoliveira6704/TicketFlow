import { pool } from '../src/config/db.js';
import {
  api, createEvent, createTicketType, organizer, resetDatabase,
} from './helpers.js';

beforeEach(resetDatabase);
afterAll(() => pool.end());

const graphql = (query, variables, headers = {}) => (
  api().post('/api/events/graphql').set(headers).send({ query, variables })
);

test('returns an event with its venue and availability in one query', async () => {
  const event = await createEvent();
  await createTicketType(event.id);
  await createTicketType(event.id, { name: 'VIP', price: 9000, capacity: 2 });

  const res = await graphql(`query ($id: ID!) {
    event(id: $id) {
      title startsAt availableSeats venue { name city }
      ticketTypes { name price availableSeats soldOut }
    }
  }`, { id: event.id });

  expect(res.body.errors).toBeUndefined();
  expect(res.body.data.event).toEqual({
    title: 'Jazz Night',
    startsAt: event.startsAt,
    availableSeats: 12,
    venue: { name: 'Test Hall', city: 'Porto' },
    ticketTypes: [
      { name: 'General', price: 2500, availableSeats: 10, soldOut: false },
      { name: 'VIP', price: 9000, availableSeats: 2, soldOut: false },
    ],
  });
});

test('filters with variables and applies the same visibility rules as REST', async () => {
  const draft = await createEvent({ publish: false });
  const query = `query ($from: DateTime, $category: Category) {
    events(from: $from, category: $category) { id status }
  }`;
  const variables = { from: new Date().toISOString(), category: 'music' };
  expect((await graphql(query, variables)).body.data.events).toEqual([]);
  expect((await graphql(query, variables, organizer)).body.data.events).toEqual([{ id: draft.id, status: 'draft' }]);
  expect((await graphql('query ($id: ID!) { event(id: $id) { id } }', { id: draft.id })).body)
    .toEqual({ data: { event: null } });
});

test('invalid input gives our error code', async () => {
  const res = await graphql('{ events(limit: 1000) { id } }');
  expect(res.body.errors[0].extensions.code).toBe('VALIDATION_ERROR');
  expect(res.body.errors[0].extensions.stacktrace).toBeUndefined();
});
