// RF13 + RF14 against a real MongoDB, with a fake Orders service over HTTP.
import { createServer } from 'node:http';
import { describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';

const describeIfMongo = process.env.MONGO_URL ? describe : describe.skip;

const userId = '00000000-0000-0000-0000-000000000001';
const orderId = '0a000000-0000-4000-8000-000000000001';
const APPROVED = '4242424242424242';
const DECLINED = '4000000000000002';

describeIfMongo('POST /api/payments', () => {
  let app;
  let orders;
  let service;
  let paymentModel;
  let cancelledOrderModel;
  let db;
  let order;
  let ordersStatus;
  let lastHeaders;

  beforeAll(async () => {
    orders = createServer((req, res) => {
      lastHeaders = req.headers;
      const found = ordersStatus === 200 && req.headers['x-user-id'] === order.userId;
      res.writeHead(ordersStatus === 200 && !found ? 404 : ordersStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(found ? order : { error: { code: 'NOT_FOUND', message: 'x' } }));
    });
    await new Promise((resolve) => { orders.listen(0, '127.0.0.1', resolve); });
    process.env.ORDERS_URL = `http://127.0.0.1:${orders.address().port}`;

    // Imported after ORDERS_URL is set, because env.js reads it on load
    db = await import('../src/config/db.js');
    paymentModel = await import('../src/models/payment.model.js');
    cancelledOrderModel = await import('../src/models/cancelledOrder.model.js');
    service = await import('../src/services/payment.service.js');
    app = (await import('../src/app.js')).createApp();
    await db.connectDb(process.env.MONGO_URL);
    await paymentModel.ensureIndexes();
  });

  beforeEach(async () => {
    ordersStatus = 200;
    order = {
      id: orderId, userId, status: 'pending', total: 5000, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    await paymentModel.deleteAll();
    await cancelledOrderModel.deleteAll();
  });

  afterAll(async () => {
    await paymentModel.deleteAll();
    await cancelledOrderModel.deleteAll();
    await db.disconnectDb();
    await new Promise((resolve) => { orders.close(resolve); });
  });

  const pay = (body = {}, user = userId) => request(app)
    .post('/api/payments')
    .set('X-User-Id', user)
    .set('X-Correlation-Id', 'corr-1')
    .send({ orderId, cardNumber: APPROVED, ...body });

  const rawPayments = () => mongoose.connection.collection('payments').find().toArray();

  test('approves the payment with the amount from Orders and saves the event with it', async () => {
    const res = await pay();

    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/payments/${res.body.id}`);
    expect(res.body).toMatchObject({ orderId, userId, amount: 5000, status: 'succeeded', cardLast4: '4242' });
    expect(res.body.outbox).toBeUndefined();
    expect(lastHeaders['x-correlation-id']).toBe('corr-1');

    const [stored] = await rawPayments();
    expect(stored.outbox).toHaveLength(1);
    expect(stored.outbox[0]).toMatchObject({
      type: 'payment.succeeded', correlationId: 'corr-1', data: { orderId, userId, amount: 5000 },
    });
  });

  test('never stores the full card number', async () => {
    await pay();
    expect(JSON.stringify(await rawPayments())).not.toContain(APPROVED);
  });

  test('a declined card is stored as failed, and the order can be tried again', async () => {
    const declined = await pay({ cardNumber: DECLINED });
    expect(declined.status).toBe(201);
    expect(declined.body.status).toBe('failed');
    const [stored] = await rawPayments();
    expect(stored.outbox[0]).toMatchObject({ type: 'payment.failed', data: { reason: 'card_declined' } });

    expect((await pay()).body.status).toBe('succeeded');
  });

  test('concurrent requests for the same order charge it once', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => pay()));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.body.error?.code === 'ORDER_ALREADY_PAID')).toHaveLength(9);
    expect(await rawPayments()).toHaveLength(1);
  });

  test('the same order id in upper case cannot be paid again', async () => {
    await pay();
    const res = await pay({ orderId: orderId.toUpperCase() });
    expect(res.body.error.code).toBe('ORDER_ALREADY_PAID');
  });

  test.each([
    ['ORDER_NOT_PAYABLE', { status: 'cancelled' }],
    ['ORDER_EXPIRED', { expiresAt: new Date(0).toISOString() }],
  ])('409 %s', async (code, changes) => {
    Object.assign(order, changes);
    const res = await pay();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(code);
    expect(await rawPayments()).toHaveLength(0);
  });

  test('404 for an order of another user', async () => {
    const res = await pay({}, '00000000-0000-0000-0000-000000000002');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
  });

  test('503 when Orders fails', async () => {
    ordersStatus = 500;
    const res = await pay();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('ORDERS_UNAVAILABLE');
  });

  test.each([
    ['a client amount', { amount: 1 }],
    ['a bad order id', { orderId: 'nope' }],
    ['a bad card', { cardNumber: 'abc' }],
  ])('400 on %s', async (_name, body) => {
    const res = await pay(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('cancelling a paid order refunds it once', async () => {
    const { body } = await pay();

    const refunded = await service.handleOrderCancelled(orderId);
    expect(refunded).toMatchObject({ id: body.id, status: 'refunded', refund: { reason: 'order_cancelled' } });
    expect(await service.handleOrderCancelled(orderId)).toBeNull();

    const res = await request(app).get(`/api/payments/${body.id}`).set('X-User-Id', userId);
    expect(res.body.status).toBe('refunded');
  });

  test('a cancellation that arrives before the payment is saved still refunds it', async () => {
    await service.handleOrderCancelled(orderId);
    const res = await pay();
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('refunded');
  });

  test('a cancellation racing with the payment always ends refunded or unpaid', async () => {
    for (let i = 0; i < 10; i += 1) {
      await paymentModel.deleteAll();
      await cancelledOrderModel.deleteAll();
      await Promise.all([pay(), service.handleOrderCancelled(orderId)]);
      const [stored] = await rawPayments();
      expect(stored.status).toBe('refunded');
    }
  });
});
