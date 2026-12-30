import { randomUUID } from 'node:crypto';
import * as paymentModel from '../models/payment.model.js';
import { getCorrelationId, logger } from '../config/logger.js';
import { isPublisherReady, publish } from '../messaging/publisher.js';

const RELAY_INTERVAL_MS = 5000;

/** Builds the envelope shared by every service (see .agents/events.md). */
export function buildEvent(type, data) {
  return { id: randomUUID(), type, occurredAt: new Date(), correlationId: getCorrelationId(), data };
}

/**
 * Publishes an event already saved in a payment's outbox, then removes it.
 * Never throws: when it fails, the event stays saved and the relay tries again.
 * A crash between the two steps publishes it twice with the same id, and
 * consumers skip duplicate ids.
 */
export async function deliver(event) {
  if (!isPublisherReady()) return;
  try {
    await publish(event);
    await paymentModel.removeEvent(event.id);
    logger.info({ eventType: event.type, messageId: event.id }, 'event published');
  } catch (err) {
    logger.warn({ err, eventType: event.type, messageId: event.id }, 'event not published, will retry');
  }
}

/** Publishes what the first attempt left behind. */
export async function relayPending(olderThanMs = RELAY_INTERVAL_MS) {
  if (!isPublisherReady()) return;
  const events = await paymentModel.findPendingEvents(new Date(Date.now() - olderThanMs));
  for (const event of events) await deliver(event);
}

/** @returns {() => void} stops the relay */
export function startRelay() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await relayPending();
    } catch (err) {
      logger.error({ err }, 'outbox relay failed');
    } finally {
      running = false;
    }
  }, RELAY_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
