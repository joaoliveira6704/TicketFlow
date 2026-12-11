// Venue data access. SQL only: no business rules here.
import { query } from '../config/db.js';

// camelCase field -> snake_case column, for fields that can be written
const WRITABLE_COLUMNS = {
  name: 'name',
  address: 'address',
  city: 'city',
  capacity: 'capacity',
};

function toVenue(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    city: row.city,
    capacity: row.capacity,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function findAll({ city, limit = 20, offset = 0 } = {}) {
  const params = [];
  let where = '';
  if (city) {
    params.push(city);
    where = `WHERE city ILIKE $${params.length}`;
  }
  params.push(limit, offset);
  const { rows } = await query(
    `SELECT * FROM venues ${where}
     ORDER BY name
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows.map(toVenue);
}

export async function findById(id) {
  const { rows } = await query('SELECT * FROM venues WHERE id = $1', [id]);
  return toVenue(rows[0]);
}

export async function create({ name, address, city, capacity }) {
  const { rows } = await query(
    `INSERT INTO venues (name, address, city, capacity)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [name, address, city, capacity],
  );
  return toVenue(rows[0]);
}

/** Partial update: only the fields present in `changes` are written. */
export async function update(id, changes) {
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
  const { rows } = await query(
    `UPDATE venues SET ${sets.join(', ')}, updated_at = now()
     WHERE id = $${params.length}
     RETURNING *`,
    params,
  );
  return toVenue(rows[0]);
}

/** @returns {Promise<boolean>} true if a row was deleted */
export async function remove(id) {
  const { rowCount } = await query('DELETE FROM venues WHERE id = $1', [id]);
  return rowCount > 0;
}

/** Number of events (any status) that use this venue. */
export async function countEvents(id) {
  const { rows } = await query('SELECT count(*)::int AS total FROM events WHERE venue_id = $1', [id]);
  return rows[0].total;
}
