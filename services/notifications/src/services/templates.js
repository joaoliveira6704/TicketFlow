// Turns a domain event (RabbitMQ envelope) into the notifications to send.
// Pure functions, no I/O: easy to test and to extend with new event types.
//
// The payload fields read for each event are listed in .agents/events.md.
import { InvalidMessageError } from '../utils/errors.js';

/** Routing keys this service listens to (see .agents/events.md). */
export const HANDLED_EVENTS = [
  'order.created',
  'payment.succeeded',
  'payment.failed',
  'order.cancelled',
  'tickets.issued',
  'event.updated',
];

/** Money travels in cents (never floats). 1990 -> "19.90 €" */
function formatMoney(cents) {
  return Number.isInteger(cents) ? `${(cents / 100).toFixed(2)} €` : null;
}

function requireField(data, field, type) {
  if (!data[field]) throw new InvalidMessageError(`${type}: data.${field} is required`);
  return data[field];
}

/** One notification for the customer in data.userId. */
function forCustomer(data, type, subject, message) {
  const userId = requireField(data, 'userId', type);
  return [{ userId, subject, message }];
}

const BUILDERS = {
  'order.created': (data, type) => {
    const orderId = requireField(data, 'orderId', type);
    const until = data.expiresAt ? `until ${data.expiresAt}` : 'for 10 minutes';
    const total = formatMoney(data.total);
    return forCustomer(data, type, 'Reservation held',
      `Your seats for order ${orderId} are held ${until}.`
      + `${total ? ` Total: ${total}.` : ''} Complete the payment to confirm the order.`);
  },

  'payment.succeeded': (data, type) => {
    const orderId = requireField(data, 'orderId', type);
    const amount = formatMoney(data.amount);
    return forCustomer(data, type, 'Payment received',
      `We received your payment${amount ? ` of ${amount}` : ''} for order ${orderId}. Your tickets are on the way.`);
  },

  'payment.failed': (data, type) => {
    const orderId = requireField(data, 'orderId', type);
    const reason = data.reason ? ` (${data.reason})` : '';
    return forCustomer(data, type, 'Payment failed',
      `The payment for order ${orderId} failed${reason}. Your reserved seats were released.`);
  },

  'order.cancelled': (data, type) => {
    const orderId = requireField(data, 'orderId', type);
    return forCustomer(data, type, 'Order cancelled',
      `Order ${orderId} was cancelled. If you already paid, the refund is on its way.`);
  },

  'tickets.issued': (data, type) => {
    const orderId = requireField(data, 'orderId', type);
    const tickets = Array.isArray(data.tickets) ? data.tickets : [];
    const codes = tickets.map((ticket) => ticket.code).filter(Boolean);
    const issued = codes.length === 0
      ? `The tickets for order ${orderId} were issued.`
      : `${codes.length} ticket${codes.length === 1 ? '' : 's'} for order ${orderId} ${codes.length === 1 ? 'was' : 'were'} issued: ${codes.join(', ')}.`;
    return forCustomer(data, type, 'Your tickets are ready', `${issued} Show the QR code at the entrance.`);
  },

  // Sent to every ticket holder. Notifications can't read the Tickets database,
  // so the publisher must list the holders in data.userIds.
  'event.updated': (data, type) => {
    const eventId = requireField(data, 'eventId', type);
    const userIds = Array.isArray(data.userIds) ? [...new Set(data.userIds.filter(Boolean))] : [];
    const name = data.name ? `"${data.name}"` : `Event ${eventId}`;
    const cancelled = data.status === 'cancelled';
    const subject = cancelled ? 'Event cancelled' : 'Event updated';
    const message = cancelled
      ? `${name} was cancelled. Your order will be refunded.`
      : `${name} was updated. Check the new details before the event.`;
    return userIds.map((userId) => ({ userId, subject, message }));
  },
};

/**
 * @param {{ type: string, data: object }} envelope a validated message envelope
 * @returns {Array<{ userId: string, subject: string, message: string }>}
 *   empty for event types this service does not handle
 */
export function buildNotifications({ type, data }) {
  const build = BUILDERS[type];
  return build ? build(data, type) : [];
}
