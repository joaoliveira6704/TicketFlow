import pg from 'pg';

const { Pool, types } = pg;

// Return DATE columns (e.g. events.event_date) as 'YYYY-MM-DD' strings
// instead of JS Dates at local midnight, which shift with the server timezone.
const DATE_OID = 1082;
types.setTypeParser(DATE_OID, (value) => value);

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

/**
 * Runs a parameterized query on the shared pool.
 * @param {string} text SQL with $1, $2... placeholders
 * @param {unknown[]} [params]
 */
export function query(text, params = []) {
  return pool.query(text, params);
}
