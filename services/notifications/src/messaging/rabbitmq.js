// RabbitMQ consumer: one durable queue bound to every event Notifications cares
// about, on the shared topic exchange (see .agents/events.md).
//
//   ticketflow.events --(routing keys)--> notifications --(rejected)--> notifications.dlq
//
// Rules:
//   - manual ack, only after the notifications are saved;
//   - idempotent: the model skips (message id, user) pairs it already stored;
//   - a message that can never work (bad JSON or envelope) goes straight to the DLQ;
//   - any other error is retried once (requeue), then goes to the DLQ;
//   - every log line carries the message's correlationId.
import amqp from 'amqplib';
import { InvalidMessageError } from '../utils/errors.js';
import { HANDLED_EVENTS } from '../services/templates.js';

export const EXCHANGE = 'ticketflow.events';
export const QUEUE = 'notifications';
export const DEAD_LETTER_QUEUE = `${QUEUE}.dlq`;
const PREFETCH = 10;

/** Declares exchange, queue, DLQ and bindings. Idempotent: every replica runs it on start. */
export async function setupTopology(channel) {
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
  // Rejected messages go through the default exchange straight to the DLQ
  await channel.assertQueue(QUEUE, {
    durable: true,
    deadLetterExchange: '',
    deadLetterRoutingKey: DEAD_LETTER_QUEUE,
  });
  for (const key of HANDLED_EVENTS) {
    await channel.bindQueue(QUEUE, EXCHANGE, key);
  }
}

/**
 * Builds the function that processes one delivery. Exported for tests.
 * @param {import('amqplib').Channel} channel
 * @param {(envelope: unknown, log: import('pino').Logger) => Promise<unknown>} handle
 * @param {import('pino').Logger} logger
 * @param {() => void} [onCancelled] called when the broker cancels the consumer
 */
export function createMessageHandler(channel, handle, logger, onCancelled) {
  return async function onMessage(msg) {
    if (!msg) {
      // e.g. the queue was deleted. Staying up would look healthy but receive nothing.
      logger.error('consumer cancelled by RabbitMQ');
      onCancelled?.();
      return;
    }

    let envelope;
    try {
      envelope = JSON.parse(msg.content.toString());
    } catch {
      logger.error({ routingKey: msg.fields.routingKey }, 'message is not valid JSON, sent to DLQ');
      channel.nack(msg, false, false);
      return;
    }

    const log = logger.child({
      correlationId: envelope?.correlationId,
      messageId: envelope?.id,
      eventType: envelope?.type ?? msg.fields.routingKey,
    });

    try {
      await handle(envelope, log);
      channel.ack(msg);
    } catch (err) {
      if (err instanceof InvalidMessageError) {
        log.warn({ error: err.message }, 'invalid message, sent to DLQ');
        channel.nack(msg, false, false);
      } else if (!msg.fields.redelivered) {
        log.warn({ error: err.message }, 'failed to process message, will retry once');
        channel.nack(msg, false, true);
      } else {
        log.error({ error: err.stack || String(err) }, 'failed to process message again, sent to DLQ');
        channel.nack(msg, false, false);
      }
    }
  };
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** RabbitMQ may start after us (Compose/Swarm): retry with a growing delay. */
async function connectWithRetry(url, logger, attempts = 10) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await amqp.connect(url);
    } catch (err) {
      if (attempt >= attempts) throw err;
      const delay = Math.min(1000 * attempt, 10_000);
      logger.warn({ attempt, delayMs: delay, error: err.message }, 'RabbitMQ not reachable, retrying');
      await sleep(delay);
    }
  }
}

/**
 * Connects, declares the topology and starts consuming.
 * @param {{ url: string, handle: Function, logger: import('pino').Logger, onConnectionLost: Function }} options
 *   onConnectionLost is called if the connection drops or the broker cancels the consumer.
 * @returns {Promise<{ close: () => Promise<void> }>}
 */
export async function startConsumer({ url, handle, logger, onConnectionLost }) {
  const connection = await connectWithRetry(url, logger);
  let closing = false;

  connection.on('error', (err) => logger.error({ error: err.message }, 'RabbitMQ connection error'));
  connection.on('close', () => {
    if (!closing) onConnectionLost?.();
  });

  const channel = await connection.createChannel();
  await setupTopology(channel);
  await channel.prefetch(PREFETCH);
  await channel.consume(QUEUE, createMessageHandler(channel, handle, logger, onConnectionLost), { noAck: false });
  logger.info({ queue: QUEUE, exchange: EXCHANGE, routingKeys: HANDLED_EVENTS }, 'consuming domain events');

  return {
    async close() {
      closing = true;
      await connection.close();
    },
  };
}
