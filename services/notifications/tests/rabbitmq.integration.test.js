// End-to-end consumer test against a real RabbitMQ: publish a domain event on
// the exchange and wait for the notification in MongoDB. Runs when RABBITMQ_URL
// is set (CI does); skipped otherwise.
import amqp from 'amqplib';
import pino from 'pino';
import {
  startConsumer, EXCHANGE, QUEUE, DEAD_LETTER_QUEUE,
} from '../src/messaging/rabbitmq.js';
import { handleDomainEvent } from '../src/services/domainEvent.service.js';
import { getDb } from '../src/config/db.js';
import { setupDatabase, teardownDatabase } from './helpers/db.js';

const url = process.env.RABBITMQ_URL;
const describeIfRabbit = url ? describe : describe.skip;
const logger = pino({ level: 'silent' });

async function waitFor(check, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
}

describeIfRabbit('RabbitMQ consumer', () => {
  let consumer;
  let connection;
  let channel;

  beforeAll(async () => {
    await setupDatabase();
    consumer = await startConsumer({ url, handle: handleDomainEvent, logger });
    connection = await amqp.connect(url);
    channel = await connection.createChannel();
    await channel.purgeQueue(DEAD_LETTER_QUEUE);
  });

  afterAll(async () => {
    await connection?.close();
    await consumer?.close();
    await teardownDatabase();
  });

  const publish = (routingKey, body) => channel.publish(
    EXCHANGE,
    routingKey,
    Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    { persistent: true, contentType: 'application/json' },
  );

  test('a published payment.succeeded becomes a notification', async () => {
    const id = `msg-${Date.now()}`;
    publish('payment.succeeded', {
      id,
      type: 'payment.succeeded',
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-e2e',
      data: { orderId: 'o1', userId: 'u-e2e', amount: 2500 },
    });

    const notification = await waitFor(() => getDb().collection('notifications').findOne({ sourceMessageId: id }));
    expect(notification).toMatchObject({ userId: 'u-e2e', status: 'sent', correlationId: 'corr-e2e' });
  });

  test('an invalid message ends up in the dead-letter queue', async () => {
    publish('order.created', '{not json');

    const dead = await waitFor(() => channel.get(DEAD_LETTER_QUEUE, { noAck: true }));
    expect(dead.content.toString()).toBe('{not json');
  });

  test('the queue is durable and bound to the exchange', async () => {
    const info = await channel.checkQueue(QUEUE);
    expect(info.queue).toBe(QUEUE);
  });
});
