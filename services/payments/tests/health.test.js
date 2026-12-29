import { jest, describe, test, expect, beforeAll } from '@jest/globals';
import request from 'supertest';

let dbConnected = true;
jest.unstable_mockModule('../src/config/db.js', () => ({
  isDbConnected: () => dbConnected,
  connectDb: jest.fn(),
  disconnectDb: jest.fn(),
}));

let app;
beforeAll(async () => {
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

describe('GET /health', () => {
  test('returns 200 when MongoDB is connected', async () => {
    dbConnected = true;
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'payments', db: 'up' });
  });

  test('returns 503 when MongoDB is down', async () => {
    dbConnected = false;
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.db).toBe('down');
  });
});

describe('cross-cutting middlewares', () => {
  test('echoes X-Correlation-Id', async () => {
    const res = await request(app).get('/health').set('X-Correlation-Id', 'abc-123');
    expect(res.headers['x-correlation-id']).toBe('abc-123');
  });

  test('creates a correlation id when missing', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('unknown routes use the shared error body', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
  });

  test('payments routes require the gateway user header', async () => {
    const res = await request(app).get('/api/payments');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
  });

  test('serves the OpenAPI spec with the payments paths', async () => {
    const res = await request(app).get('/api/payments/docs.json');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.paths)).toEqual(
      expect.arrayContaining(['/health', '/api/payments', '/api/payments/{id}']),
    );
  });
});
