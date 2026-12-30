// The real publisher against RabbitMQ. Runs only when RABBITMQ_URL is set, as in CI.
import amqp from 'amqplib';
import { pool } from '../src/config/db.js';
import { EXCHANGE, startPublisher } from '../src/messaging/publisher.js';
import { api, createEvent, organizer, resetDatabase } from './helpers.js';

const url = process.env.RABBITMQ_URL;
const run = url ? test : test.skip;

beforeEach(resetDatabase);
afterAll(() => pool.end());

run('a cancelled event reaches the exchange', async () => {
  const connection = await amqp.connect(url);
  const channel = await connection.createChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  const { queue } = await channel.assertQueue('', { exclusive: true });
  await channel.bindQueue(queue, EXCHANGE, 'event.updated');

  const event = await createEvent();
  // Other suites may share the broker, so look for this event only
  const received = new Promise((resolve) => {
    channel.consume(queue, (msg) => {
      const message = JSON.parse(msg.content.toString());
      if (message.data.eventId === event.id) resolve(message);
    }, { noAck: true });
  });
  await api().patch(`/api/events/${event.id}`).set(organizer).send({ status: 'cancelled' });

  const publisher = startPublisher(url);
  try {
    expect(await received).toMatchObject({ type: 'event.updated', data: { status: 'cancelled', userIds: [] } });
  } finally {
    await publisher.stop();
    await connection.close();
  }
}, 15_000);
