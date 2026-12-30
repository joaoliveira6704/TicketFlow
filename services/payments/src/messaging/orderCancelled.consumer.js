// order.cancelled -> refund. Manual ack only after the refund is saved.
//   invalid message   -> dead-letter queue
//   any other failure -> retried once, then dead-letter queue
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { logger, requestContext } from '../config/logger.js';
import { InvalidMessageError } from '../errors/AppError.js';
import { EXCHANGE } from './publisher.js';

export const QUEUE = 'payments.order-cancelled';
export const DEAD_LETTER_QUEUE = `${QUEUE}.dlq`;
const ROUTING_KEY = 'order.cancelled';
const PREFETCH = 10;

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

/**
 * Processes one delivery. Exported for tests.
 * @param {(orderId: string) => Promise<unknown>} handle
 * @param {() => void} [onCancelled] called when the broker cancels the consumer
 */
export function createMessageHandler(channel, handle, onCancelled) {
  return async function onMessage(msg) {
    if (!msg) {
      onCancelled?.();
      return;
    }
    try {
      const { data, correlationId } = parseMessage(msg);
      await requestContext.run({ correlationId: correlationId ?? randomUUID() }, () => handle(data.orderId));
    } catch (err) {
      const retry = !(err instanceof InvalidMessageError) && !msg.fields.redelivered;
      logger.error({ err, retry }, 'could not process order.cancelled');
      channel.nack(msg, false, retry);
      return;
    }
    channel.ack(msg);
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
