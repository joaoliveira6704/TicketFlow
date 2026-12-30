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

  test('PATCH changes only the description, and only for the owner', async () => {
    const { id } = await paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'succeeded' });
    const patch = (user, body) => request(app).patch(`/api/payments/${id}`).set('X-User-Id', user).send(body);

    const res = await patch('u1', { description: 'Birthday' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, description: 'Birthday', amount: 4500, status: 'succeeded' });
    expect((await patch('u1', { description: 'x', amount: 1 })).status).toBe(400);
    expect((await patch('u2', { description: 'x' })).status).toBe(404);
  });

  test('DELETE removes failed payments only', async () => {
    const paid = await paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'succeeded' });
    const failed = await paymentModel.create({ orderId, userId: 'u1', amount: 4500, status: 'failed' });
    const event = { id: 'e1', type: 'payment.failed', occurredAt: new Date(), data: {} };
    const unpublished = await paymentModel.create({
      orderId, userId: 'u1', amount: 4500, status: 'failed', outbox: [event],
    });
    const remove = (id, user = 'u1') => request(app).delete(`/api/payments/${id}`).set('X-User-Id', user);

    expect((await remove(failed.id, 'u2')).status).toBe(404);
    expect((await remove(failed.id)).status).toBe(204);
    expect((await remove(failed.id)).status).toBe(404);
    expect((await remove(paid.id)).body.error.code).toBe('PAYMENT_NOT_DELETABLE');
    expect((await remove(unpublished.id)).status).toBe(409); // its event would be lost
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
