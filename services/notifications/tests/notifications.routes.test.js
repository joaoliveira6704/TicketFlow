// Integration tests: REST API against MongoDB, through the real Express app.
import request from 'supertest';
import app from '../src/app.js';
import { notify } from '../src/services/notification.service.js';
import { setupDatabase, clearDatabase, teardownDatabase } from './helpers/db.js';

const customer = '00000000-0000-0000-0000-000000000001';
const otherCustomer = '00000000-0000-0000-0000-000000000002';
const admin = '44444444-4444-4444-8444-444444444444';

const as = (userId, role = 'customer') => ({ 'X-User-Id': userId, 'X-User-Role': role });

// createdAt has millisecond precision: wait a bit so "newest first" is deterministic
const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });

async function seed(userId, type = 'tickets.issued') {
  await tick();
  const [notification] = await notify([{ userId, type, subject: 'Hello', message: 'World' }]);
  return notification;
}

beforeAll(setupDatabase);
afterEach(clearDatabase);
afterAll(teardownDatabase);

describe('GET /health', () => {
  test('answers 200 without identity', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('docs', () => {
  test('serves the OpenAPI spec without identity', async () => {
    const res = await request(app).get('/api/notifications/docs.json');
    expect(res.status).toBe(200);
    expect(res.body.paths).toHaveProperty('/api/notifications');
  });
});

describe('identity and correlation id', () => {
  test('401 without X-User-Id, in the common error format', async () => {
    const res = await request(app).get('/api/notifications');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Missing user identity' } });
  });

  test('returns the caller correlation id, or creates one', async () => {
    const sent = await request(app).get('/health').set('X-Correlation-Id', 'abc-123');
    expect(sent.headers['x-correlation-id']).toBe('abc-123');

    const created = await request(app).get('/health');
    expect(created.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('GET /api/notifications', () => {
  test('lists only the caller notifications, newest first', async () => {
    const first = await seed(customer);
    const second = await seed(customer, 'payment.succeeded');
    await seed(otherCustomer);

    const res = await request(app).get('/api/notifications').set(as(customer));

    expect(res.status).toBe(200);
    expect(res.body.map((n) => n.id)).toEqual([second.id, first.id]);
  });

  test('filters by type and read state', async () => {
    const read = await seed(customer);
    await seed(customer, 'payment.succeeded');
    await request(app).patch(`/api/notifications/${read.id}`).set(as(customer)).send({ read: true });

    const byType = await request(app).get('/api/notifications?type=payment.succeeded').set(as(customer));
    expect(byType.body).toHaveLength(1);

    const unread = await request(app).get('/api/notifications?read=false').set(as(customer));
    expect(unread.body.map((n) => n.type)).toEqual(['payment.succeeded']);
  });

  test('only admins can read another user history', async () => {
    await seed(otherCustomer);

    const denied = await request(app).get(`/api/notifications?userId=${otherCustomer}`).set(as(customer));
    expect(denied.status).toBe(403);

    const allowed = await request(app).get(`/api/notifications?userId=${otherCustomer}`).set(as(admin, 'admin'));
    expect(allowed.status).toBe(200);
    expect(allowed.body).toHaveLength(1);
  });

  test('400 on invalid query', async () => {
    const res = await request(app).get('/api/notifications?limit=0').set(as(customer));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /api/notifications/:id', () => {
  test('owner and admin can read it, others get 404', async () => {
    const notification = await seed(customer);

    const own = await request(app).get(`/api/notifications/${notification.id}`).set(as(customer));
    expect(own.status).toBe(200);
    expect(own.body.subject).toBe('Hello');

    const byAdmin = await request(app).get(`/api/notifications/${notification.id}`).set(as(admin, 'admin'));
    expect(byAdmin.status).toBe(200);

    const other = await request(app).get(`/api/notifications/${notification.id}`).set(as(otherCustomer));
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe('NOTIFICATION_NOT_FOUND');
  });

  test('400 when the id is not a uuid', async () => {
    const res = await request(app).get('/api/notifications/not-a-uuid').set(as(customer));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/notifications', () => {
  const body = { userId: customer, subject: 'Doors open at 20:00', message: 'One hour earlier.' };

  test('admin sends a manual notification: 201 + Location', async () => {
    const res = await request(app).post('/api/notifications').set(as(admin, 'admin')).send(body);

    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/notifications/${res.body.id}`);
    expect(res.body).toMatchObject({ userId: customer, type: 'manual', status: 'sent', sourceMessageId: null });
    expect(res.body.correlationId).toBe(res.headers['x-correlation-id']);

    const history = await request(app).get('/api/notifications').set(as(customer));
    expect(history.body).toHaveLength(1);
  });

  test('403 for non-admins', async () => {
    const res = await request(app).post('/api/notifications').set(as(customer)).send(body);
    expect(res.status).toBe(403);
  });

  test('400 on unknown or missing fields', async () => {
    const res = await request(app).post('/api/notifications').set(as(admin, 'admin')).send({ ...body, extra: 1 });
    expect(res.status).toBe(400);

    const missing = await request(app).post('/api/notifications').set(as(admin, 'admin')).send({ userId: customer });
    expect(missing.status).toBe(400);
  });

  test('400 on invalid JSON', async () => {
    const res = await request(app)
      .post('/api/notifications')
      .set(as(admin, 'admin'))
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });
});

describe('PATCH /api/notifications/:id', () => {
  test('owner marks as read and unread', async () => {
    const notification = await seed(customer);

    const read = await request(app).patch(`/api/notifications/${notification.id}`).set(as(customer)).send({ read: true });
    expect(read.status).toBe(200);
    expect(read.body.readAt).not.toBeNull();

    const unread = await request(app).patch(`/api/notifications/${notification.id}`).set(as(customer)).send({ read: false });
    expect(unread.body.readAt).toBeNull();
  });

  test('404 for someone else notification', async () => {
    const notification = await seed(customer);
    const res = await request(app).patch(`/api/notifications/${notification.id}`).set(as(otherCustomer)).send({ read: true });
    expect(res.status).toBe(404);
  });

  test('400 without a boolean read', async () => {
    const notification = await seed(customer);
    const res = await request(app).patch(`/api/notifications/${notification.id}`).set(as(customer)).send({ read: 'yes' });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/notifications/:id', () => {
  test('owner deletes: 204, then 404', async () => {
    const notification = await seed(customer);

    const res = await request(app).delete(`/api/notifications/${notification.id}`).set(as(customer));
    expect(res.status).toBe(204);

    const again = await request(app).get(`/api/notifications/${notification.id}`).set(as(customer));
    expect(again.status).toBe(404);
  });

  test('another customer cannot delete it', async () => {
    const notification = await seed(customer);
    const res = await request(app).delete(`/api/notifications/${notification.id}`).set(as(otherCustomer));
    expect(res.status).toBe(404);
  });
});

test('unknown routes answer 404 in the common format', async () => {
  const res = await request(app).get('/nope');
  expect(res.status).toBe(404);
  expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
});
