// Runs against a real MongoDB. CI sets MONGO_URL; locally: docker compose up -d payments-db
import { describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { connectDb, disconnectDb } from '../src/config/db.js';
import * as paymentModel from '../src/models/payment.model.js';

const describeIfMongo = process.env.MONGO_URL ? describe : describe.skip;

describeIfMongo('payments API with MongoDB', () => {
  const app = createApp();
  const orderId = '3f1c2a4e-1b2c-4d5e-8f90-1234567890ab';

  beforeAll(async () => {
    await connectDb(process.env.MONGO_URL);
    await paymentModel.ensureIndexes();
  });
  afterAll(async () => {
    await paymentModel.deleteAll();
    await disconnectDb();
  });
  beforeEach(() => paymentModel.deleteAll());

  test('GET /api/payments lists only the current user payments', async () => {
    await paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'succeeded' });
    await paymentModel.create({ orderId: 'other', userId: 'u2', amount: 100, status: 'failed' });

    const res = await request(app).get('/api/payments').set('X-User-Id', 'u1');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ orderId, amount: 4500, currency: 'EUR', status: 'succeeded' });
    expect(res.body[0].id).toEqual(expect.any(String));
    expect(res.body[0]._id).toBeUndefined();
  });

  test('GET /api/payments/:id returns 404 for an invalid id', async () => {
    const res = await request(app).get('/api/payments/not-an-object-id').set('X-User-Id', 'u1');
    expect(res.status).toBe(404);
  });

  test('the database rejects a second paid payment for the same order', async () => {
    await paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'succeeded' });
    await expect(
      paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'succeeded' }),
    ).resolves.toBeNull();
  });

  test('failed attempts for the same order are allowed', async () => {
    await paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'failed' });
    await expect(
      paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'succeeded' }),
    ).resolves.toMatchObject({ status: 'succeeded' });
  });
});
