// Handles one domain event received from RabbitMQ: validate the envelope,
// build the notifications and store/send them.
import { z } from 'zod';
import { buildNotifications } from './templates.js';
import { notify } from './notification.service.js';
import { InvalidMessageError } from '../utils/errors.js';

// Envelope shared by every service (see .agents/events.md)
const envelopeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  occurredAt: z.string().optional(),
  correlationId: z.string().optional(),
  data: z.record(z.unknown()),
});

/**
 * @param {unknown} message the parsed JSON body of the RabbitMQ message
 * @param {import('pino').Logger} log
 * @returns {Promise<object[]>} the notifications created now (empty for duplicates or ignored types)
 * @throws {InvalidMessageError} when the message can never be processed
 */
export async function handleDomainEvent(message, log) {
  const result = envelopeSchema.safeParse(message);
  if (!result.success) {
    throw new InvalidMessageError(`Invalid envelope: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const envelope = result.data;

  const drafts = buildNotifications(envelope);
  if (drafts.length === 0) {
    log.info({ type: envelope.type }, 'no notification for this event');
    return [];
  }

  // userIds (event.updated) lists every ticket holder: don't copy it into each user's notification
  const { userIds, ...data } = envelope.data;
  return notify(
    drafts.map((draft) => ({ ...draft, type: envelope.type, data })),
    { correlationId: envelope.correlationId, sourceMessageId: envelope.id, log },
  );
}
