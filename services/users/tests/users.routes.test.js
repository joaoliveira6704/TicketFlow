// Integration tests: real Express app + real Postgres (DATABASE_URL).
// The gateway is simulated the way Traefik does it: call /auth/verify with the
// client's Authorization header, then send the returned X-User-* headers to the route.
import { describe, test, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { pool } from '../src/config/db.js';
import { runMigrations } from '../src/db/migrate.js';

const PASSWORD = 'Password123!';

beforeAll(async () => {
  await runMigrations();
});

beforeEach(async () => {
  await pool.query('TRUNCATE users');
});

afterAll(async () => {
  await pool.end();
});

// ---------- helpers ----------

async function register(email, name = 'Test User') {
  const res = await request(app).post('/api/users/auth/register').send({ email, password: PASSWORD, name });
  expect(res.status).toBe(201);
  return res.body;
}

async function login(email, password = PASSWORD) {
  return request(app).post('/api/users/auth/login').send({ email, password });
}

/** Registers a user, gives it a role directly in the DB, and returns its token. */
async function userWithRole(email, role) {
  const user = await register(email);
  if (role !== 'customer') await pool.query('UPDATE users SET role = $1 WHERE id = $2', [role, user.id]);
  const res = await login(email);
  return { ...user, role, token: res.body.token };
}

/** What Traefik does: verify the token, then forward the identity headers. */
async function viaGateway(token) {
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  const verify = await request(app).get('/api/users/auth/verify').set(auth);
  if (verify.status !== 200) return { status: verify.status, headers: null };
  const headers = {};
  if (verify.headers['x-user-id']) headers['X-User-Id'] = verify.headers['x-user-id'];
  if (verify.headers['x-user-role']) headers['X-User-Role'] = verify.headers['x-user-role'];
  return { status: 200, headers };
}

// ---------- tests ----------

describe('GET /health', () => {
  test('returns ok and echoes the correlation id', async () => {
    const res = await request(app).get('/health').set('X-Correlation-Id', 'abc-123');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-correlation-id']).toBe('abc-123');
  });
});

describe('POST /api/users/auth/register', () => {
  test('creates a customer, sets Location, never returns the hash', async () => {
    const res = await request(app)
      .post('/api/users/auth/register')
      .send({ email: '  Ana@Example.COM ', password: PASSWORD, name: 'Ana' });

    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/users/${res.body.id}`);
    expect(res.body).toMatchObject({ email: 'ana@example.com', name: 'Ana', role: 'customer', active: true });
    expect(res.body).not.toHaveProperty('passwordHash');
    expect(res.body).not.toHaveProperty('password_hash');
  });

  test('ignores attempts to pick a role', async () => {
    const res = await request(app)
      .post('/api/users/auth/register')
      .send({ email: 'x@example.com', password: PASSWORD, name: 'X', role: 'admin' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('a duplicate email (any case) is 409 EMAIL_TAKEN', async () => {
    await register('ana@example.com');
    const res = await request(app)
      .post('/api/users/auth/register')
      .send({ email: 'ANA@example.com', password: PASSWORD, name: 'Ana 2' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  test.each([
    [{ email: 'not-an-email', password: PASSWORD, name: 'Ana' }],
    [{ email: 'a@example.com', password: 'short', name: 'Ana' }],
    [{ email: 'a@example.com', password: 'x'.repeat(73), name: 'Ana' }],
    [{ email: 'a@example.com', password: PASSWORD }],
  ])('rejects invalid input %#', async (body) => {
    const res = await request(app).post('/api/users/auth/register').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('a body that is not JSON is 400 INVALID_JSON', async () => {
    const res = await request(app)
      .post('/api/users/auth/register')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });
});

describe('POST /api/users/auth/login', () => {
  test('returns a 1-hour Bearer token', async () => {
    const user = await register('ana@example.com');
    const res = await login('ANA@example.com');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tokenType: 'Bearer', expiresIn: 3600, user: { id: user.id } });
    expect(jwt.decode(res.body.token)).toMatchObject({ sub: user.id, role: 'customer' });
  });

  test('wrong password and unknown email give the same 401', async () => {
    await register('ana@example.com');
    const wrong = await login('ana@example.com', 'WrongPassword1');
    const unknown = await login('nobody@example.com');

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  test('a deactivated account gets 403 ACCOUNT_DISABLED', async () => {
    const user = await register('ana@example.com');
    await pool.query('UPDATE users SET active = false WHERE id = $1', [user.id]);
    const res = await login('ana@example.com');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });
});

describe('GET /api/users/auth/verify', () => {
  test('a valid token returns the identity headers', async () => {
    const ana = await userWithRole('ana@example.com', 'customer');
    const res = await request(app).get('/api/users/auth/verify').set('Authorization', `Bearer ${ana.token}`);

    expect(res.status).toBe(200);
    expect(res.headers['x-user-id']).toBe(ana.id);
    expect(res.headers['x-user-role']).toBe('customer');
  });

  test('no token is anonymous: 200 without identity headers', async () => {
    const res = await request(app).get('/api/users/auth/verify');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ authenticated: false });
    expect(res.headers['x-user-id']).toBeUndefined();
    expect(res.headers['x-user-role']).toBeUndefined();
  });

  test('garbage and expired tokens are 401', async () => {
    const ana = await register('ana@example.com');
    const expired = jwt.sign({ role: 'customer' }, process.env.JWT_SECRET, {
      subject: ana.id, issuer: 'ticketflow-users', expiresIn: -1,
    });

    const garbage = await request(app).get('/api/users/auth/verify').set('Authorization', 'Bearer not.a.jwt');
    const old = await request(app).get('/api/users/auth/verify').set('Authorization', `Bearer ${expired}`);

    expect(garbage.status).toBe(401);
    expect(garbage.body.error.code).toBe('INVALID_TOKEN');
    expect(old.status).toBe(401);
    expect(old.body.error.code).toBe('TOKEN_EXPIRED');
  });

  test('role changes and deactivation apply to tokens already issued', async () => {
    const admin = await userWithRole('admin@example.com', 'admin');
    const ana = await userWithRole('ana@example.com', 'customer');
    const adminHeaders = (await viaGateway(admin.token)).headers;

    await request(app).patch(`/api/users/${ana.id}/role`).set(adminHeaders).send({ role: 'organizer' }).expect(200);
    expect((await viaGateway(ana.token)).headers['X-User-Role']).toBe('organizer');

    await request(app).patch(`/api/users/${ana.id}/status`).set(adminHeaders).send({ active: false }).expect(200);
    expect((await viaGateway(ana.token)).status).toBe(401);
  });
});

describe('/api/users/me', () => {
  test('requires a logged-in caller', async () => {
    const anonymous = (await viaGateway(undefined)).headers;
    const res = await request(app).get('/api/users/me').set(anonymous);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  test('reads and renames the profile; email and role cannot be changed', async () => {
    const ana = await userWithRole('ana@example.com', 'customer');
    const headers = (await viaGateway(ana.token)).headers;

    const me = await request(app).get('/api/users/me').set(headers);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: ana.id, email: 'ana@example.com' });

    const renamed = await request(app).patch('/api/users/me').set(headers).send({ name: 'Ana Maria' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Ana Maria');

    const sneaky = await request(app).patch('/api/users/me').set(headers).send({ name: 'Ana', role: 'admin' });
    expect(sneaky.status).toBe(400);
    const email = await request(app).patch('/api/users/me').set(headers).send({ email: 'new@example.com' });
    expect(email.status).toBe(400);
  });

  test('changes the password: old one stops working, new one works', async () => {
    const ana = await userWithRole('ana@example.com', 'customer');
    const headers = (await viaGateway(ana.token)).headers;

    const wrong = await request(app).patch('/api/users/me/password').set(headers)
      .send({ currentPassword: 'nope', newPassword: 'NewPassword1' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

    const ok = await request(app).patch('/api/users/me/password').set(headers)
      .send({ currentPassword: PASSWORD, newPassword: 'NewPassword1' });
    expect(ok.status).toBe(204);

    expect((await login('ana@example.com')).status).toBe(401);
    expect((await login('ana@example.com', 'NewPassword1')).status).toBe(200);
  });
});

describe('admin user management', () => {
  test('non-admins get 403 on every admin route', async () => {
    const org = await userWithRole('org@example.com', 'organizer');
    const headers = (await viaGateway(org.token)).headers;

    const responses = await Promise.all([
      request(app).get('/api/users').set(headers),
      request(app).get(`/api/users/${org.id}`).set(headers),
      request(app).patch(`/api/users/${org.id}/role`).set(headers).send({ role: 'admin' }),
      request(app).patch(`/api/users/${org.id}/status`).set(headers).send({ active: false }),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  test('lists with filters and paging', async () => {
    const admin = await userWithRole('admin@example.com', 'admin');
    await register('ana@example.com', 'Ana');
    await register('rui@example.com', 'Rui');
    const headers = (await viaGateway(admin.token)).headers;

    const all = await request(app).get('/api/users?limit=2').set(headers);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ total: 3, limit: 2, offset: 0 });
    expect(all.body.items).toHaveLength(2);
    expect(all.body.items[0]).not.toHaveProperty('passwordHash');

    const customers = await request(app).get('/api/users?role=customer&search=ana').set(headers);
    expect(customers.body.total).toBe(1);
    expect(customers.body.items[0].email).toBe('ana@example.com');

    const literal = await request(app).get('/api/users?search=%25').set(headers);
    expect(literal.body.total).toBe(0);

    const bad = await request(app).get('/api/users?role=superuser').set(headers);
    expect(bad.status).toBe(400);
  });

  test('gets a user, 404 for unknown id, 400 for a bad id', async () => {
    const admin = await userWithRole('admin@example.com', 'admin');
    const headers = (await viaGateway(admin.token)).headers;

    expect((await request(app).get(`/api/users/${admin.id}`).set(headers)).status).toBe(200);

    const missing = await request(app).get('/api/users/00000000-0000-4000-8000-000000000999').set(headers);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('USER_NOT_FOUND');

    expect((await request(app).get('/api/users/not-a-uuid').set(headers)).status).toBe(400);
  });

  test('an admin cannot change their own role or status', async () => {
    const admin = await userWithRole('admin@example.com', 'admin');
    const headers = (await viaGateway(admin.token)).headers;

    const role = await request(app).patch(`/api/users/${admin.id}/role`).set(headers).send({ role: 'customer' });
    const status = await request(app).patch(`/api/users/${admin.id}/status`).set(headers).send({ active: false });
    expect(role.status).toBe(403);
    expect(role.body.error.code).toBe('CANNOT_MODIFY_SELF');
    expect(status.body.error.code).toBe('CANNOT_MODIFY_SELF');
  });
});

describe('deleting accounts', () => {
  test('a user deletes their own account: token and login stop working, email is free again', async () => {
    await register('gone@example.com');
    const { token } = (await login('gone@example.com')).body;
    const { headers } = await viaGateway(token);

    expect((await request(app).delete('/api/users/me').set(headers)).status).toBe(204);
    expect((await viaGateway(token)).status).toBe(401);
    expect((await login('gone@example.com')).status).toBe(401);
    expect((await request(app).delete('/api/users/me')).status).toBe(401);
    await register('gone@example.com');
  });

  test('an admin deletes others but never themselves; nobody else can', async () => {
    const admin = await userWithRole('admin@example.com', 'admin');
    const customer = await userWithRole('ana@example.com', 'customer');
    const asAdmin = (await viaGateway(admin.token)).headers;
    const asCustomer = (await viaGateway(customer.token)).headers;

    expect((await request(app).delete(`/api/users/${admin.id}`).set(asCustomer)).status).toBe(403);
    for (const url of [`/api/users/${admin.id}`, '/api/users/me']) {
      const res = await request(app).delete(url).set(asAdmin);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('CANNOT_MODIFY_SELF');
    }
    expect((await request(app).delete(`/api/users/${customer.id}`).set(asAdmin)).status).toBe(204);
    expect((await request(app).delete(`/api/users/${customer.id}`).set(asAdmin)).status).toBe(404);
  });
});

describe('unknown routes', () => {
  test('return 404 ROUTE_NOT_FOUND', async () => {
    const res = await request(app).put('/api/users/me');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
  });
});
