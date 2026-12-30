// Data access for users. The only file that runs SQL against the users table.
// No business rules here: those live in services/.
import { query } from '../config/db.js';

const COLUMNS = 'id, email, password_hash, name, role, active, created_at, updated_at';

/**
 * @typedef {object} UserRow
 * @property {string} id
 * @property {string} email
 * @property {string} passwordHash
 * @property {string} name
 * @property {'customer'|'organizer'|'admin'} role
 * @property {boolean} active
 * @property {Date} createdAt
 * @property {Date} updatedAt
 */

/** @returns {UserRow | null} */
function toUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    name: row.name,
    role: row.role,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** What the API returns: never the password hash. */
export function toPublicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

/** @param {{ email: string, passwordHash: string, name: string }} data */
export async function create({ email, passwordHash, name }) {
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, name)
     VALUES (lower($1), $2, $3)
     RETURNING ${COLUMNS}`,
    [email, passwordHash, name],
  );
  return toUser(rows[0]);
}

export async function findById(id) {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
  return toUser(rows[0]);
}

export async function findByEmail(email) {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users WHERE email = lower($1)`, [email]);
  return toUser(rows[0]);
}

/**
 * @param {{ role?: string, active?: boolean, search?: string, limit: number, offset: number }} filters
 * @returns {Promise<{ items: UserRow[], total: number }>}
 */
export async function list({ role, active, search, limit, offset }) {
  const where = [];
  const params = [];
  if (role !== undefined) {
    params.push(role);
    where.push(`role = $${params.length}`);
  }
  if (active !== undefined) {
    params.push(active);
    where.push(`active = $${params.length}`);
  }
  if (search !== undefined) {
    // Escape LIKE wildcards so the search text is matched literally
    params.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(name ILIKE $${params.length} OR email ILIKE $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const { rows } = await query(
    `SELECT ${COLUMNS}, count(*) OVER () AS total
     FROM users ${whereSql}
     ORDER BY created_at DESC, id
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );

  let total = rows.length ? Number(rows[0].total) : 0;
  if (!rows.length && offset > 0) {
    // Past the last page: the window count is not available, ask for it
    const count = await query(`SELECT count(*) AS total FROM users ${whereSql}`, params);
    total = Number(count.rows[0].total);
  }
  return { items: rows.map(toUser), total };
}

/**
 * Updates the given fields and returns the new row (null if the id does not exist).
 * @param {string} id
 * @param {{ name?: string, role?: string, active?: boolean, passwordHash?: string }} changes
 */
export async function update(id, changes) {
  const columns = { name: 'name', role: 'role', active: 'active', passwordHash: 'password_hash' };
  const sets = [];
  const params = [];
  for (const [key, column] of Object.entries(columns)) {
    if (changes[key] === undefined) continue;
    params.push(changes[key]);
    sets.push(`${column} = $${params.length}`);
  }
  if (!sets.length) return findById(id);

  params.push(id);
  const { rows } = await query(
    `UPDATE users SET ${sets.join(', ')}, updated_at = now()
     WHERE id = $${params.length}
     RETURNING ${COLUMNS}`,
    params,
  );
  return toUser(rows[0]);
}

/** @returns {Promise<boolean>} true if a row was deleted */
export async function remove(id) {
  const { rowCount } = await query('DELETE FROM users WHERE id = $1', [id]);
  return rowCount > 0;
}
