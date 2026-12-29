// Entry point: prepares the database and starts the HTTP server.
// Run with `npm start` (or `npm run dev` to restart on file changes).
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { pool } from './config/db.js';
import { runMigrations } from './db/migrate.js';
import app from './app.js';

async function main() {
  // 1. Database first: if migrations fail we never accept traffic
  const applied = await runMigrations();
  logger.info(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database is up to date');

  // 2. Start answering HTTP
  const server = app.listen(env.port, () => logger.info(`Users service listening on ${env.port}`));

  // 3. Clean shutdown (docker stop sends SIGTERM, Ctrl+C sends SIGINT)
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    logger.info(`${signal} received, shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
    // Don't hang forever on open keep-alive connections
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch(async (err) => {
  logger.fatal({ err }, 'Users service failed to start');
  await pool.end().catch(() => {});
  process.exit(1);
});
