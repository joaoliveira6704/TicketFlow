// RabbitMQ connection: one channel to publish payment.*, one to consume order.cancelled.
import amqp from 'amqplib';
import { logger } from '../config/logger.js';
import { EXCHANGE, setPublisherChannel } from './publisher.js';
import { startOrderCancelledConsumer } from './orderCancelled.consumer.js';

const MAX_ATTEMPTS = 10;
const RECONNECT_DELAY_MS = 1000;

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

  // Without a listener, a channel error would crash the process
  const watch = (channel) => {
    channel.on('error', (err) => logger.error({ err }, 'RabbitMQ channel error'));
    channel.on('close', lost);
    return channel;
  };

  let publishChannel;
  try {
    publishChannel = watch(await connection.createConfirmChannel());
    await publishChannel.assertExchange(EXCHANGE, 'topic', { durable: true });
    await startOrderCancelledConsumer(watch(await connection.createChannel()), onOrderCancelled, lost);
    setPublisherChannel(publishChannel);
  } catch (err) {
    closing = true;
    await connection.close().catch(() => {});
    throw err;
  }

  return {
    async close() {
      closing = true;
      await publishChannel.waitForConfirms().catch(() => {});
      await connection.close();
    },
  };
}

/**
 * Keeps a connection open until close() is called: when it drops (e.g. a RabbitMQ
 * node dies), connects again. Messages wait in the durable queue meanwhile.
 * @returns {{ close: () => Promise<void> }}
 */
export function runMessaging(options) {
  let closing = false;
  let current;

  const loop = async () => {
    while (!closing) {
      try {
        let onConnectionLost;
        const lost = new Promise((resolve) => { onConnectionLost = resolve; });
        current = await startMessaging({ ...options, onConnectionLost });
        if (closing) return;
        await lost;
        if (closing) return;
        logger.warn('lost connection to RabbitMQ, reconnecting');
        await current.close().catch(() => {});
      } catch (err) {
        logger.warn({ error: err.message }, 'could not connect to RabbitMQ, trying again');
      }
      await sleep(RECONNECT_DELAY_MS);
    }
  };
  loop();

  return {
    async close() {
      closing = true;
      await current?.close().catch(() => {});
    },
  };
}
