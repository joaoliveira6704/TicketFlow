// Entry point: prepares the database, starts the HTTP server and the background job.
// Run with `npm start` (or `npm run dev` to restart on file changes).
import app from './app.js';
import { pool } from './config/db.js';
import { runMigrations } from './db/migrate.js';
import { logger } from './config/logger.js';
import { startPublisher } from './messaging/publisher.js';
import * as finishEventsJob from './jobs/finishEvents.job.js';

const PORT = Number(process.env.PORT) || 3000;
const FINISH_JOB_INTERVAL_MS = Number(process.env.FINISH_JOB_INTERVAL_MS) || 60_000;

async function main() {
  // 1. Database first: if migrations fail we never accept traffic
  const applied = await runMigrations();
  logger.info(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database is up to date');

  // 2. Start answering HTTP
  const server = app.listen(PORT, () => logger.info(`Events service listening on ${PORT}`));

  // 3. Background job: published events that already ended -> finished
  finishEventsJob.start(FINISH_JOB_INTERVAL_MS);

  // 4. Publish event.updated. Not awaited: the API works while the broker is down
  const publisher = process.env.RABBITMQ_URL ? startPublisher(process.env.RABBITMQ_URL) : null;
  if (!publisher) logger.warn('RABBITMQ_URL is not set: event.updated will not be published');

  // 5. Clean shutdown (docker stop sends SIGTERM, Ctrl+C sends SIGINT)
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    logger.info(`${signal} received, shutting down`);
    finishEventsJob.stop();
    server.close(async () => {
      await publisher?.stop();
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
  logger.fatal({ err }, 'Events service failed to start');
  await pool.end().catch(() => {});
  process.exit(1);
});
