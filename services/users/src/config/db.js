import pg from 'pg';
import { env } from './env.js';
import { logger } from './logger.js';

export const pool = new pg.Pool({
  connectionString: env.databaseUrl,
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
