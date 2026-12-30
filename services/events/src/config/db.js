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

/**
 * Runs `work` in a transaction: commits when it resolves, rolls back when it throws.
 * @template T
 * @param {(client: import('pg').PoolClient) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
