// Event data access. SQL only: no business rules here.
import { query, withTransaction } from '../config/db.js';
import { enqueueEventUpdated } from './outbox.model.js';
import { hasActive } from './reservation.model.js';

// camelCase field -> snake_case column, for fields that can be written
const WRITABLE_COLUMNS = {
  venueId: 'venue_id',
  title: 'title',
  description: 'description',
  category: 'category',
  startsAt: 'starts_at',
  endsAt: 'ends_at',
  cancelUntil: 'cancel_until',
  status: 'status',
};

// Event columns plus its venue, so reads return the venue in one query
const SELECT_WITH_VENUE = `
  SELECT e.*,
         v.name     AS venue_name,
         v.address  AS venue_address,
         v.city     AS venue_city,
         v.capacity AS venue_capacity
  FROM events e
  JOIN venues v ON v.id = e.venue_id`;

function toEvent(row) {
  if (!row) return null;
  const event = {
    id: row.id,
    organizerId: row.organizer_id,
    venueId: row.venue_id,
    title: row.title,
    description: row.description,
    category: row.category,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    cancelUntil: row.cancel_until,
    eventDate: row.event_date,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.venue_name !== undefined) {
    event.venue = {
      id: row.venue_id,
      name: row.venue_name,
      address: row.venue_address,
      city: row.venue_city,
      capacity: row.venue_capacity,
    };
  }
  return event;
}

/**
 * Search events.
 * @param {object} filters
 * @param {string} [filters.q] text searched in the title
 * @param {string} [filters.city]
 * @param {string} [filters.category]
 * @param {string} [filters.venueId]
 * @param {string[]} [filters.statuses] allowed statuses (the service decides these)
 * @param {string} [filters.organizerId] when set, also include this organizer's events in any status
 * @param {string} [filters.ownerId] only events created by this organizer
 * @param {Date} [filters.from] events starting at or after
 * @param {Date} [filters.to] events starting at or before
 */
export async function findAll({
  q, city, category, venueId, statuses, organizerId, ownerId, from, to, limit = 20, offset = 0,
} = {}) {
  const conditions = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    conditions.push(sql.replace('?', `$${params.length}`));
  };

  if (q) add('e.title ILIKE ?', `%${q}%`);
  if (city) add('v.city ILIKE ?', city);
  if (category) add('e.category = ?', category);
  if (venueId) add('e.venue_id = ?', venueId);
  if (ownerId) add('e.organizer_id = ?', ownerId);
  if (from) add('e.starts_at >= ?', from);
  if (to) add('e.starts_at <= ?', to);

  if (statuses?.length) {
    params.push(statuses);
    let statusSql = `e.status = ANY($${params.length})`;
    if (organizerId) {
      params.push(organizerId);
      statusSql = `(${statusSql} OR e.organizer_id = $${params.length})`;
    }
    conditions.push(statusSql);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);
  const { rows } = await query(
    `${SELECT_WITH_VENUE}
     ${where}
     ORDER BY e.starts_at
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows.map(toEvent);
}

export async function findById(id) {
  const { rows } = await query(`${SELECT_WITH_VENUE} WHERE e.id = $1`, [id]);
  return toEvent(rows[0]);
}

/**
 * The active (draft or published) event holding a venue on a given day, if any.
 * @param {string} venueId
 * @param {string|Date} startsAt any instant on that day; the day is computed in Lisbon time
 * @param {string} [excludeEventId] ignore this event (used when updating it)
 */
export async function findByVenueAndDate(venueId, startsAt, excludeEventId = null) {
  const { rows } = await query(
    `SELECT * FROM events
     WHERE venue_id = $1
       AND event_date = ($2::timestamptz AT TIME ZONE 'Europe/Lisbon')::date
       AND status IN ('draft', 'published')
       AND ($3::uuid IS NULL OR id <> $3::uuid)
     LIMIT 1`,
    [venueId, startsAt, excludeEventId],
  );
  return toEvent(rows[0]);
}

/** Active event at a venue on a calendar date (YYYY-MM-DD). */
export async function findByVenueOnDate(venueId, date) {
  const { rows } = await query(
    `SELECT * FROM events
     WHERE venue_id = $1 AND event_date = $2::date AND status IN ('draft', 'published')
     LIMIT 1`,
    [venueId, date],
  );
  return toEvent(rows[0]);
}

export async function create({
  organizerId, venueId, title, description, category, startsAt, endsAt, cancelUntil = null,
}) {
  const { rows } = await query(
    `INSERT INTO events (organizer_id, venue_id, title, description, category, starts_at, ends_at, cancel_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [organizerId, venueId, title, description, category, startsAt, endsAt, cancelUntil],
  );
  return findById(rows[0].id);
}

/**
 * Partial update: only the fields present in `changes` are written.
 * @param {object} [options]
 * @param {boolean} [options.onlyWithoutSales] refuse (return null) if any seat is reserved
 * @param {string} [options.announce] correlation id: also save an event.updated message
 */
export async function update(id, changes, { onlyWithoutSales = false, announce } = {}) {
  const sets = [];
  const params = [];
  for (const [field, column] of Object.entries(WRITABLE_COLUMNS)) {
    if (changes[field] !== undefined) {
      params.push(changes[field]);
      sets.push(`${column} = $${params.length}`);
    }
  }
  if (sets.length === 0) return findById(id);

  params.push(id);
  const updated = await withTransaction(async (client) => {
    // Reservations take a shared lock on the event, so none can slip in after this check
    await client.query('SELECT 1 FROM events WHERE id = $1 FOR UPDATE', [id]);
    if (onlyWithoutSales && (await hasActive(id, client))) return false;
    const { rows } = await client.query(
      `UPDATE events SET ${sets.join(', ')}, updated_at = now()
       WHERE id = $${params.length}
       RETURNING id, title, status`,
      params,
    );
    if (!rows[0]) return false;
    if (announce) await enqueueEventUpdated(client, rows[0], announce);
    return true;
  });
  return updated ? findById(id) : null;
}

/** @returns {Promise<boolean>} true if a row was deleted */
export async function remove(id) {
  const { rowCount } = await query('DELETE FROM events WHERE id = $1', [id]);
  return rowCount > 0;
}

/**
 * Marks published events that already ended as finished.
 * @returns {Promise<string[]>} ids of the events that were finished
 */
export async function finishPast() {
  const { rows } = await query(
    `UPDATE events SET status = 'finished', updated_at = now()
     WHERE status = 'published' AND ends_at < now()
     RETURNING id`,
  );
  return rows.map((r) => r.id);
}
