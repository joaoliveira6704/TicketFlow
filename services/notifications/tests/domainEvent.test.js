// Integration tests: domain event -> notifications stored in MongoDB.
import pino from 'pino';
import { handleDomainEvent } from '../src/services/domainEvent.service.js';
import { InvalidMessageError } from '../src/utils/errors.js';
import { getDb } from '../src/config/db.js';
import { setupDatabase, clearDatabase, teardownDatabase } from './helpers/db.js';

const log = pino({ level: 'silent' });
const userId = '00000000-0000-0000-0000-000000000001';

const envelope = (overrides = {}) => ({
  id: 'msg-1',
  type: 'tickets.issued',
  occurredAt: '2026-12-15T18:30:00Z',
  correlationId: 'corr-1',
  data: { orderId: 'o1', userId, tickets: [{ code: 'TF-1' }] },
  ...overrides,
});

const stored = () => getDb().collection('notifications').find().toArray();

beforeAll(setupDatabase);
afterEach(clearDatabase);
afterAll(teardownDatabase);

describe('handleDomainEvent', () => {
  test('stores and sends a notification with the message ids', async () => {
    const [notification] = await handleDomainEvent(envelope(), log);

    expect(notification).toMatchObject({
      userId,
      type: 'tickets.issued',
      channel: 'email',
      status: 'sent',
      sourceMessageId: 'msg-1',
      correlationId: 'corr-1',
      readAt: null,
    });
    expect(notification.sentAt).toBeInstanceOf(Date);
    expect(await stored()).toHaveLength(1);
  });

  test('is idempotent: the same message twice notifies once', async () => {
    await handleDomainEvent(envelope(), log);
    const second = await handleDomainEvent(envelope(), log);

    expect(second).toEqual([]);
    expect(await stored()).toHaveLength(1);
  });

  test('sends a notification that was saved but not sent before a crash', async () => {
    await handleDomainEvent(envelope(), log);
    await getDb().collection('notifications').updateOne({}, { $set: { status: 'pending', sentAt: null } });

    const [resent] = await handleDomainEvent(envelope(), log);

    expect(resent.status).toBe('sent');
    expect(await stored()).toHaveLength(1);
  });

  test('event.updated notifies every holder and does not store the holder list', async () => {
    const created = await handleDomainEvent(envelope({
      type: 'event.updated',
      data: { eventId: 'e1', status: 'cancelled', userIds: ['u1', 'u2'] },
    }), log);

    expect(created.map((n) => n.userId).sort()).toEqual(['u1', 'u2']);
    expect(created[0].data).toEqual({ eventId: 'e1', status: 'cancelled' });
  });

  test('ignores event types it does not handle', async () => {
    expect(await handleDomainEvent(envelope({ type: 'order.confirmed' }), log)).toEqual([]);
    expect(await stored()).toHaveLength(0);
  });

  test('rejects an envelope without id', async () => {
    const { id, ...withoutId } = envelope();
    await expect(handleDomainEvent(withoutId, log)).rejects.toThrow(InvalidMessageError);
  });
});
