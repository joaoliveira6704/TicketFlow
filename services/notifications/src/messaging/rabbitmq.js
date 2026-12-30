// RabbitMQ consumer: one durable queue bound to every event Notifications cares
// about, on the shared topic exchange (see .agents/events.md).
//
//   ticketflow.events --(routing keys)--> notifications --(rejected)--> notifications.dlq
//
// Rules:
//   - manual ack, only after the notifications are saved;
//   - idempotent: the model skips (message id, user) pairs it already stored;
//   - a message that can never work (bad JSON or envelope) goes straight to the DLQ;
//   - any other error is retried for about 40 s, then goes to the DLQ;
//   - every log line carries the message's correlationId.
import amqp from 'amqplib';
import { InvalidMessageError } from '../utils/errors.js';
import { HANDLED_EVENTS } from '../services/templates.js';

export const EXCHANGE = 'ticketflow.events';
export const QUEUE = 'notifications';
export const DEAD_LETTER_QUEUE = `${QUEUE}.dlq`;
const PREFETCH = 10;
const RECONNECT_DELAY_MS = 1000;
// Waits before trying a message again. Together they are longer than a database
// failover (about 20 s), so messages don't end in the dead-letter queue.
const RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000, 20_000];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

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

async function handleWithRetries(handle, envelope, log, delaysMs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await handle(envelope, log);
    } catch (err) {
      if (err instanceof InvalidMessageError || attempt >= delaysMs.length) throw err;
      log.warn({ error: err.message, delayMs: delaysMs[attempt] }, 'failed to process message, will try again');
      await sleep(delaysMs[attempt]);
    }
  }
}

/** Answers the broker. If the channel closed meanwhile, the broker delivers the message again. */
function settle(answer, log) {
  try {
    answer();
  } catch (err) {
    log.warn({ error: err.message }, 'channel closed before the message was acknowledged');
  }
}

/**
 * Builds the function that processes one delivery. Exported for tests.
 * @param {import('amqplib').Channel} channel
 * @param {(envelope: unknown, log: import('pino').Logger) => Promise<unknown>} handle
 * @param {import('pino').Logger} logger
 * @param {() => void} [onCancelled] called when the broker cancels the consumer
 * @param {number[]} [retryDelaysMs]
 */
export function createMessageHandler(channel, handle, logger, onCancelled, retryDelaysMs = RETRY_DELAYS_MS) {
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
      await handleWithRetries(handle, envelope, log, retryDelaysMs);
    } catch (err) {
      if (err instanceof InvalidMessageError) {
        log.warn({ error: err.message }, 'invalid message, sent to DLQ');
        settle(() => channel.nack(msg, false, false), log);
      } else if (!msg.fields.redelivered) {
        log.warn({ error: err.message }, 'failed to process message, back to the queue once');
        settle(() => channel.nack(msg, false, true), log);
      } else {
        log.error({ error: err.stack || String(err) }, 'failed to process message again, sent to DLQ');
        settle(() => channel.nack(msg, false, false), log);
      }
      return;
    }
    settle(() => channel.ack(msg), log);
  };
}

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

  try {
    const channel = await connection.createChannel();
    // Without a listener, a channel error would crash the process
    channel.on('error', (err) => logger.error({ error: err.message }, 'RabbitMQ channel error'));
    channel.on('close', () => { if (!closing) onConnectionLost?.(); });
    await setupTopology(channel);
    await channel.prefetch(PREFETCH);
    await channel.consume(QUEUE, createMessageHandler(channel, handle, logger, onConnectionLost), { noAck: false });
  } catch (err) {
    closing = true;
    await connection.close().catch(() => {});
    throw err;
  }
  logger.info({ queue: QUEUE, exchange: EXCHANGE, routingKeys: HANDLED_EVENTS }, 'consuming domain events');

  return {
    async close() {
      closing = true;
      await connection.close();
    },
  };
}

/**
 * Keeps a connection open until close() is called: when it drops (e.g. a RabbitMQ
 * node dies), connects again. Messages wait in the durable queue meanwhile.
 * @returns {{ close: () => Promise<void> }}
 */
export function runConsumer(options) {
  const { logger } = options;
  let closing = false;
  let current;

  const loop = async () => {
    while (!closing) {
      try {
        let onConnectionLost;
        const lost = new Promise((resolve) => { onConnectionLost = resolve; });
        current = await startConsumer({ ...options, onConnectionLost });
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
