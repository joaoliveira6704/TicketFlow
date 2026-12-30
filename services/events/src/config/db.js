import pg from 'pg';
import { logger } from './logger.js';

const { Pool, types } = pg;

// Return DATE columns (e.g. events.event_date) as 'YYYY-MM-DD' strings
// instead of JS Dates at local midnight, which shift with the server timezone.
const DATE_OID = 1082;
types.setTypeParser(DATE_OID, (value) => value);

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Notice a connection whose other end vanished, instead of waiting on it forever
  keepAlive: true,
  keepAliveInitialDelayMillis: 5000,
  // Fail instead of hanging while there is no primary to connect to
  connectionTimeoutMillis: 5000,
});

// When the database fails over, idle connections break. Without a listener that
// would crash the process; the pool opens new ones by itself.
pool.on('error', (err) => logger.warn({ error: err.message }, 'Idle database connection lost'));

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
  // Losing the connection between two queries must not crash the process: the next query fails
  const onError = (err) => logger.warn({ error: err.message }, 'Database connection lost in a transaction');
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.off('error', onError);
    client.release();
  }
}
