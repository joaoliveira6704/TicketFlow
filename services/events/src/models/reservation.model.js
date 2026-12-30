// Seat reservations data access. Overselling is prevented here, in SQL:
// seats are taken with one atomic UPDATE ... WHERE available_seats >= n.
import { query, withTransaction } from '../config/db.js';

/** Thrown inside the transaction to undo the seats already taken for the order. */
export class ReservationRefused extends Error {
  /** @param {'ORDER_RELEASED'|'EVENT_NOT_ON_SALE'|'TICKET_TYPE_NOT_FOUND'|'SOLD_OUT'} reason */
  constructor(reason, ticketTypeId) {
    super(reason);
    this.reason = reason;
    this.ticketTypeId = ticketTypeId;
  }
}

async function findItems(client, orderId) {
  const { rows } = await client.query(
    `SELECT ticket_type_id, quantity, unit_price FROM reservation_items
     WHERE order_id = $1 ORDER BY ticket_type_id`,
    [orderId],
  );
  return rows.map((r) => ({ ticketTypeId: r.ticket_type_id, quantity: r.quantity, unitPrice: r.unit_price }));
}

/**
 * Takes the seats of an order, all or nothing. Repeating an order id returns the
 * first reservation instead of taking more seats.
 * @returns {Promise<{ cancelUntil: Date, items: object[] }>}
 * @throws {ReservationRefused}
 */
export function reserve({ orderId, eventId, userId, items }) {
  return withTransaction(async (client) => {
    // Shared lock: many reservations at once, but not while the event is being
    // cancelled or moved. It also makes sure cancelling sees every ticket holder.
    const event = await client.query(
      `SELECT coalesce(cancel_until, starts_at) AS cancel_until
       FROM events WHERE id = $1 AND status = 'published' AND starts_at > now() FOR SHARE`,
      [eventId],
    );
    if (event.rowCount === 0) throw new ReservationRefused('EVENT_NOT_ON_SALE');
    const cancelUntil = event.rows[0].cancel_until;

    const inserted = await client.query(
      `INSERT INTO reservations (order_id, event_id, user_id) VALUES ($1, $2, $3)
       ON CONFLICT (order_id) DO NOTHING`,
      [orderId, eventId, userId],
    );
    if (inserted.rowCount === 0) {
      const { rows } = await client.query('SELECT status FROM reservations WHERE order_id = $1', [orderId]);
      if (rows[0].status !== 'active') throw new ReservationRefused('ORDER_RELEASED');
      return { cancelUntil, items: await findItems(client, orderId) };
    }

    // Same lock order in every transaction, so two orders can't deadlock
    const sorted = [...items].sort((a, b) => (a.ticketTypeId < b.ticketTypeId ? -1 : 1));
    for (const { ticketTypeId, quantity } of sorted) {
      const taken = await client.query(
        `UPDATE ticket_types SET available_seats = available_seats - $3, updated_at = now()
         WHERE id = $1 AND event_id = $2 AND available_seats >= $3
         RETURNING price`,
        [ticketTypeId, eventId, quantity],
      );
      if (taken.rowCount === 0) {
        const exists = await client.query(
          'SELECT 1 FROM ticket_types WHERE id = $1 AND event_id = $2',
          [ticketTypeId, eventId],
        );
        throw new ReservationRefused(exists.rowCount ? 'SOLD_OUT' : 'TICKET_TYPE_NOT_FOUND', ticketTypeId);
      }
      await client.query(
        `INSERT INTO reservation_items (order_id, ticket_type_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4)`,
        [orderId, ticketTypeId, quantity, taken.rows[0].price],
      );
    }
    return { cancelUntil, items: await findItems(client, orderId) };
  });
}

/**
 * Gives the seats of an order back. Safe to repeat: only an active reservation returns seats.
 * @returns {Promise<boolean>} true if seats were released now
 */
export function release(orderId) {
  return withTransaction(async (client) => {
    // Unknown order: remember it as released, so a delayed reserve call can't take seats later
    const unknown = await client.query(
      `INSERT INTO reservations (order_id, status) VALUES ($1, 'released') ON CONFLICT (order_id) DO NOTHING`,
      [orderId],
    );
    if (unknown.rowCount > 0) return false;

    const released = await client.query(
      `UPDATE reservations SET status = 'released', updated_at = now()
       WHERE order_id = $1 AND status = 'active'`,
      [orderId],
    );
    if (released.rowCount === 0) return false;

    for (const { ticketTypeId, quantity } of await findItems(client, orderId)) {
      await client.query(
        'UPDATE ticket_types SET available_seats = available_seats + $2, updated_at = now() WHERE id = $1',
        [ticketTypeId, quantity],
      );
    }
    return true;
  });
}

export async function hasActive(eventId, client = { query }) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM reservations WHERE event_id = $1 AND status = 'active' LIMIT 1`,
    [eventId],
  );
  return rowCount > 0;
}
