import pg from 'pg';
import { env } from './env.js';

export const pool = new pg.Pool({
  connectionString: env.databaseUrl,
});

/**
 * Runs a parameterized query on the shared pool.
 * @param {string} text SQL with $1, $2... placeholders
 * @param {unknown[]} [params]
 */
export function query(text, params = []) {
  return pool.query(text, params);
}
