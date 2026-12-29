// Unit tests: domain event -> notification text. No database.
import { buildNotifications, HANDLED_EVENTS } from '../src/services/templates.js';
import { InvalidMessageError } from '../src/utils/errors.js';

const userId = '00000000-0000-0000-0000-000000000001';
const orderId = '0a000000-0000-4000-8000-000000000002';

describe('buildNotifications', () => {
  test('order.created tells the customer the seats are held', () => {
    const [notification] = buildNotifications({
      type: 'order.created',
      data: { orderId, userId, total: 4500, expiresAt: '2026-12-20T18:40:00Z' },
    });
    expect(notification.userId).toBe(userId);
    expect(notification.subject).toBe('Reservation held');
    expect(notification.message).toContain('until 2026-12-20T18:40:00Z');
    expect(notification.message).toContain('45.00 €');
  });

  test('payment.succeeded and payment.failed mention the order', () => {
    const [ok] = buildNotifications({ type: 'payment.succeeded', data: { orderId, userId, amount: 1990 } });
    expect(ok.subject).toBe('Payment received');
    expect(ok.message).toContain('19.90 €');

    const [failed] = buildNotifications({ type: 'payment.failed', data: { orderId, userId, reason: 'card declined' } });
    expect(failed.subject).toBe('Payment failed');
    expect(failed.message).toContain('card declined');
    expect(failed.message).toContain('released');
  });

  test('order.cancelled mentions the refund', () => {
    const [notification] = buildNotifications({ type: 'order.cancelled', data: { orderId, userId } });
    expect(notification.subject).toBe('Order cancelled');
    expect(notification.message).toContain('refund');
  });

  test('tickets.issued lists the ticket codes', () => {
    const [notification] = buildNotifications({
      type: 'tickets.issued',
      data: { orderId, userId, tickets: [{ code: 'TF-1' }, { code: 'TF-2' }] },
    });
    expect(notification.subject).toBe('Your tickets are ready');
    expect(notification.message).toContain('2 tickets');
    expect(notification.message).toContain('TF-1, TF-2');
  });

  test('event.updated creates one notification per ticket holder, without duplicates', () => {
    const notifications = buildNotifications({
      type: 'event.updated',
      data: { eventId: 'e1', name: 'Rock Night', status: 'cancelled', userIds: ['u1', 'u2', 'u1'] },
    });
    expect(notifications.map((n) => n.userId)).toEqual(['u1', 'u2']);
    expect(notifications[0].subject).toBe('Event cancelled');
    expect(notifications[0].message).toContain('Rock Night');
  });

  test('event.updated without ticket holders creates nothing', () => {
    expect(buildNotifications({ type: 'event.updated', data: { eventId: 'e1' } })).toEqual([]);
  });

  test('unknown event types create nothing', () => {
    expect(buildNotifications({ type: 'order.confirmed', data: { orderId, userId } })).toEqual([]);
  });

  test('a missing userId makes the message invalid', () => {
    expect(() => buildNotifications({ type: 'payment.succeeded', data: { orderId } }))
      .toThrow(InvalidMessageError);
  });

  test('every handled event has a template', () => {
    const data = { orderId, userId, eventId: 'e1', userIds: [userId] };
    for (const type of HANDLED_EVENTS) {
      expect(buildNotifications({ type, data })).toHaveLength(1);
    }
  });
});
