// Ticket type data access. SQL only: no business rules here.
import { query, withTransaction } from '../config/db.js';

function toTicketType(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    price: row.price,
    capacity: row.capacity,
    availableSeats: row.available_seats,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Ticket types of several events in one query (used by GraphQL to avoid N+1). */
export async function findByEventIds(eventIds) {
  const { rows } = await query(
    'SELECT * FROM ticket_types WHERE event_id = ANY($1::uuid[]) ORDER BY price, name',
    [eventIds],
  );
  return rows.map(toTicketType);
}

export const findByEventId = (eventId) => findByEventIds([eventId]);

export async function findById(eventId, id) {
  const { rows } = await query('SELECT * FROM ticket_types WHERE id = $1 AND event_id = $2', [id, eventId]);
  return toTicketType(rows[0]);
}

/** Seats already given to the event's ticket types. */
export async function totalCapacity(eventId) {
  const { rows } = await query(
    'SELECT coalesce(sum(capacity), 0)::int AS total FROM ticket_types WHERE event_id = $1',
    [eventId],
  );
  return rows[0].total;
}

/**
 * Locks the event row, so two requests can't both pass the venue capacity check.
 * @returns {Promise<number>} venue seats not taken by the event's other ticket types
 */
async function lockFreeVenueSeats(client, eventId, excludeId = null) {
  await client.query('SELECT 1 FROM events WHERE id = $1 FOR UPDATE', [eventId]);
  const { rows } = await client.query(
    `SELECT v.capacity - coalesce((
              SELECT sum(t.capacity) FROM ticket_types t
              WHERE t.event_id = e.id AND ($2::uuid IS NULL OR t.id <> $2::uuid)), 0)::int AS free
     FROM events e JOIN venues v ON v.id = e.venue_id
     WHERE e.id = $1`,
    [eventId, excludeId],
  );
  return rows[0]?.free ?? 0;
}

/** @returns the new ticket type, or `{ freeSeats }` when the venue is too small for it */
export function create(eventId, { name, price, capacity }) {
  return withTransaction(async (client) => {
    const freeSeats = await lockFreeVenueSeats(client, eventId);
    if (capacity > freeSeats) return { freeSeats };
    const { rows } = await client.query(
      `INSERT INTO ticket_types (event_id, name, price, capacity, available_seats)
       VALUES ($1, $2, $3, $4, $4) RETURNING *`,
      [eventId, name, price, capacity],
    );
    return { ticketType: toTicketType(rows[0]) };
  });
}

/**
 * Partial update. Changing the capacity moves the available seats by the same amount;
 * the WHERE refuses to go below the seats already reserved.
 * @returns `{ ticketType }` (null when seats already reserved don't fit), or `{ freeSeats }`
 */
export function update(eventId, id, { name, price, capacity }) {
  return withTransaction(async (client) => {
    if (capacity !== undefined) {
      const freeSeats = await lockFreeVenueSeats(client, eventId, id);
      if (capacity > freeSeats) return { freeSeats };
    }
    const { rows } = await client.query(
      `UPDATE ticket_types
       SET name = coalesce($3, name),
           price = coalesce($4, price),
           available_seats = available_seats + coalesce($5, capacity) - capacity,
           capacity = coalesce($5, capacity),
           updated_at = now()
       WHERE id = $1 AND event_id = $2 AND available_seats + coalesce($5, capacity) - capacity >= 0
       RETURNING *`,
      [id, eventId, name ?? null, price ?? null, capacity ?? null],
    );
    return { ticketType: toTicketType(rows[0]) };
  });
}

/** Throws a foreign key violation when the ticket type was ever reserved. */
export async function remove(eventId, id) {
  await query('DELETE FROM ticket_types WHERE id = $1 AND event_id = $2', [id, eventId]);
}
