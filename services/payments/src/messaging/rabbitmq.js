// RabbitMQ connection: one channel to publish payment.*, one to consume order.cancelled.
import amqp from 'amqplib';
import { logger } from '../config/logger.js';
import { EXCHANGE, setPublisherChannel } from './publisher.js';
import { startOrderCancelledConsumer } from './orderCancelled.consumer.js';

const MAX_ATTEMPTS = 10;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** RabbitMQ may start after us (Compose/Swarm): retry with a growing delay. */
async function connectWithRetry(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await amqp.connect(url);
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw err;
      const delayMs = Math.min(1000 * attempt, 10_000);
      logger.warn({ attempt, delayMs, reason: err.message }, 'RabbitMQ not reachable, retrying');
      await sleep(delayMs);
    }
  }
}

/**
 * @param {{ url: string, onOrderCancelled: (orderId: string) => Promise<unknown>, onConnectionLost: () => void }} options
 * @returns {Promise<{ close: () => Promise<void> }>}
 */
export async function startMessaging({ url, onOrderCancelled, onConnectionLost }) {
  const connection = await connectWithRetry(url);
  let closing = false;
  const lost = () => {
    setPublisherChannel(null);
    if (!closing) onConnectionLost();
  };
  connection.on('error', (err) => logger.error({ err }, 'RabbitMQ connection error'));
  connection.on('close', lost);

  const publishChannel = await connection.createConfirmChannel();
  await publishChannel.assertExchange(EXCHANGE, 'topic', { durable: true });
  setPublisherChannel(publishChannel);

  await startOrderCancelledConsumer(await connection.createChannel(), onOrderCancelled, lost);

  return {
    async close() {
      closing = true;
      await publishChannel.waitForConfirms().catch(() => {});
      await connection.close();
    },
  };
}
