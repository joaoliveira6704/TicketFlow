// Real RabbitMQ + MongoDB. Runs when both URLs are set (CI does).
import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import amqp from 'amqplib';
import mongoose from 'mongoose';
import { connectDb, disconnectDb } from '../src/config/db.js';
import { startMessaging } from '../src/messaging/rabbitmq.js';
import { EXCHANGE } from '../src/messaging/publisher.js';
import { DEAD_LETTER_QUEUE } from '../src/messaging/orderCancelled.consumer.js';
import * as paymentModel from '../src/models/payment.model.js';
import * as cancelledOrderModel from '../src/models/cancelledOrder.model.js';
import { buildEvent, relayPending } from '../src/services/outbox.service.js';
import { handleOrderCancelled } from '../src/services/payment.service.js';

const url = process.env.RABBITMQ_URL;
const describeIfReady = url && process.env.MONGO_URL ? describe : describe.skip;
const orderId = '0a000000-0000-4000-8000-0000000000aa';

async function waitFor(check, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
}

describeIfReady('RabbitMQ', () => {
  let messaging;
  let connection;
  let channel;
  let queue;

  beforeAll(async () => {
    await connectDb(process.env.MONGO_URL);
    await paymentModel.ensureIndexes();
    await paymentModel.deleteAll();
    await cancelledOrderModel.deleteAll();
    messaging = await startMessaging({ url, onOrderCancelled: handleOrderCancelled, onConnectionLost: () => {} });
    connection = await amqp.connect(url);
    channel = await connection.createChannel();
    ({ queue } = await channel.assertQueue('', { exclusive: true }));
    await channel.bindQueue(queue, EXCHANGE, 'payment.*');
    await channel.purgeQueue(DEAD_LETTER_QUEUE);
  });

  afterAll(async () => {
    await paymentModel.deleteAll();
    await cancelledOrderModel.deleteAll();
    await connection?.close();
    await messaging?.close();
    await disconnectDb();
  });

  test('the relay publishes a saved event in the shared envelope, then clears it', async () => {
    const event = buildEvent('payment.succeeded', { orderId, userId: 'u1', amount: 100 });
    await paymentModel.create({ orderId, userId: 'u1', amount: 100, status: 'succeeded', outbox: [event] });

    await relayPending(-1000); // include events saved just now

    const msg = await waitFor(() => channel.get(queue, { noAck: true }));
    expect(msg.fields.routingKey).toBe('payment.succeeded');
    expect(JSON.parse(msg.content.toString())).toEqual({
      id: event.id,
      type: 'payment.succeeded',
      occurredAt: event.occurredAt.toISOString(),
      data: { orderId, userId: 'u1', amount: 100 },
    });
    expect((await mongoose.connection.collection('payments').findOne({ orderId })).outbox).toEqual([]);
  });

  test('order.cancelled refunds the payment', async () => {
    channel.publish(EXCHANGE, 'order.cancelled', Buffer.from(JSON.stringify({
      id: 'm1', type: 'order.cancelled', occurredAt: new Date().toISOString(), correlationId: 'c1', data: { orderId, userId: 'u1' },
    })));
    await waitFor(() => mongoose.connection.collection('payments').findOne({ orderId, status: 'refunded' }));
  });

  test('an invalid message goes to the dead-letter queue', async () => {
    channel.publish(EXCHANGE, 'order.cancelled', Buffer.from('{not json'));
    const dead = await waitFor(() => channel.get(DEAD_LETTER_QUEUE, { noAck: true }));
    expect(dead.content.toString()).toBe('{not json');
  });
});
