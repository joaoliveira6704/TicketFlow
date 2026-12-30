// order.cancelled -> refund. Manual ack only after the refund is saved.
//   invalid message   -> dead-letter queue
//   any other failure -> retried for about 40 s, then dead-letter queue
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { logger, requestContext } from '../config/logger.js';
import { InvalidMessageError } from '../errors/AppError.js';
import { EXCHANGE } from './publisher.js';

export const QUEUE = 'payments.order-cancelled';
export const DEAD_LETTER_QUEUE = `${QUEUE}.dlq`;
const ROUTING_KEY = 'order.cancelled';
const PREFETCH = 10;
// Waits before trying a message again. Together they are longer than a database
// failover (about 20 s), so messages don't end in the dead-letter queue.
const RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000, 20_000];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const envelopeSchema = z.object({
  id: z.string().min(1),
  type: z.literal(ROUTING_KEY),
  correlationId: z.string().optional(),
  data: z.object({ orderId: z.string().uuid().toLowerCase() }),
});

function parseMessage(msg) {
  let body;
  try {
    body = JSON.parse(msg.content.toString());
  } catch {
    throw new InvalidMessageError('message is not valid JSON');
  }
  const result = envelopeSchema.safeParse(body);
  if (!result.success) {
    throw new InvalidMessageError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return result.data;
}

async function handleWithRetries(handle, orderId, delaysMs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await handle(orderId);
    } catch (err) {
      if (err instanceof InvalidMessageError || attempt >= delaysMs.length) throw err;
      logger.warn({ err, delayMs: delaysMs[attempt] }, 'could not process order.cancelled, will try again');
      await sleep(delaysMs[attempt]);
    }
  }
}

/** Answers the broker. If the channel closed meanwhile, the broker delivers the message again. */
function settle(answer) {
  try {
    answer();
  } catch (err) {
    logger.warn({ err }, 'channel closed before the message was acknowledged');
  }
}

/**
 * Processes one delivery. Exported for tests.
 * @param {(orderId: string) => Promise<unknown>} handle
 * @param {() => void} [onCancelled] called when the broker cancels the consumer
 */
export function createMessageHandler(channel, handle, onCancelled, retryDelaysMs = RETRY_DELAYS_MS) {
  return async function onMessage(msg) {
    if (!msg) {
      onCancelled?.();
      return;
    }
    try {
      const { data, correlationId } = parseMessage(msg);
      await requestContext.run({ correlationId: correlationId ?? randomUUID() }, () => (
        handleWithRetries(handle, data.orderId, retryDelaysMs)));
    } catch (err) {
      const retry = !(err instanceof InvalidMessageError) && !msg.fields.redelivered;
      logger.error({ err, retry }, 'could not process order.cancelled');
      settle(() => channel.nack(msg, false, retry));
      return;
    }
    settle(() => channel.ack(msg));
  };
}

export async function startOrderCancelledConsumer(channel, handle, onCancelled) {
  await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
  await channel.assertQueue(QUEUE, {
    durable: true,
    deadLetterExchange: '',
    deadLetterRoutingKey: DEAD_LETTER_QUEUE,
  });
  await channel.bindQueue(QUEUE, EXCHANGE, ROUTING_KEY);
  await channel.prefetch(PREFETCH);
  await channel.consume(QUEUE, createMessageHandler(channel, handle, onCancelled), { noAck: false });
  logger.info({ queue: QUEUE }, 'consuming order.cancelled');
}
