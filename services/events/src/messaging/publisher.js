// Publishes the messages saved in the outbox to the shared topic exchange.
// Runs apart from the REST API: while the broker is down, messages wait in the
// database and the connection is retried forever.
import amqp from 'amqplib';
import { logger } from '../config/logger.js';
import { publishPending } from '../models/outbox.model.js';

export const EXCHANGE = 'ticketflow.events';
const RELAY_INTERVAL_MS = 1000;
const RECONNECT_DELAY_MS = 3000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Resolves once RabbitMQ confirms it has the message. The routing key is the event type. */
function publish(channel, event) {
  return new Promise((resolve, reject) => {
    channel.publish(EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
      persistent: true,
      contentType: 'application/json',
      messageId: event.id,
      correlationId: event.correlationId,
    }, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * @param {string} url
 * @returns {{ stop: () => Promise<void> }}
 */
export function startPublisher(url) {
  let stopped = false;

  const loop = async () => {
    while (!stopped) {
      let connection;
      try {
        connection = await amqp.connect(url);
        let lost = false;
        connection.on('error', (err) => logger.error({ error: err.message }, 'RabbitMQ connection error'));
        connection.on('close', () => { lost = true; });
        const channel = await connection.createConfirmChannel();
        // Without a listener, a channel error would crash the process
        channel.on('error', (err) => logger.error({ error: err.message }, 'RabbitMQ channel error'));
        channel.on('close', () => { lost = true; });
        await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
        logger.info({ exchange: EXCHANGE }, 'connected to RabbitMQ');

        while (!stopped && !lost) {
          const { failure } = await publishPending(async (event) => {
            await publish(channel, event);
            logger.info({
              eventType: event.type, messageId: event.id, correlationId: event.correlationId,
            }, 'event published');
          });
          if (failure) throw failure;
          await sleep(RELAY_INTERVAL_MS);
        }
      } catch (err) {
        logger.warn({ error: err.message }, 'publisher failed, reconnecting');
      }
      await connection?.close().catch(() => {});
      if (!stopped) await sleep(RECONNECT_DELAY_MS);
    }
  };

  const done = loop();
  return {
    async stop() {
      stopped = true;
      await done;
    },
  };
}
