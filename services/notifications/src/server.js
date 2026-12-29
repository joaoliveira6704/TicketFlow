// Entry point: connects to MongoDB, starts the HTTP server and the RabbitMQ consumer.
// Run with `npm start` (or `npm run dev` to restart on file changes).
import app from './app.js';
import * as db from './config/db.js';
import { logger } from './config/logger.js';
import { ensureIndexes } from './models/notification.model.js';
import { startConsumer } from './messaging/rabbitmq.js';
import { handleDomainEvent } from './services/domainEvent.service.js';

const PORT = Number(process.env.PORT) || 3000;
const { RABBITMQ_URL } = process.env;

async function main() {
  // 1. Database first: without it we can't store anything
  await db.connect();
  await ensureIndexes();
  logger.info('connected to MongoDB');

  // 2. Start answering HTTP
  const server = app.listen(PORT, () => logger.info({ port: PORT }, 'notifications service listening'));

  // 3. Clean shutdown (docker stop sends SIGTERM, Ctrl+C sends SIGINT).
  //    Set up before the broker, which can take a while to connect.
  let consumer;
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    server.close(async () => {
      await consumer?.close().catch(() => {});
      await db.close();
      process.exit(0);
    });
    // Don't hang forever on open keep-alive connections
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // 4. Consume domain events. If the broker connection drops, exit and let
  //    Docker/Swarm restart us: messages wait in the durable queue meanwhile.
  if (RABBITMQ_URL) {
    consumer = await startConsumer({
      url: RABBITMQ_URL,
      handle: handleDomainEvent,
      logger,
      onConnectionLost: () => {
        logger.error('lost connection to RabbitMQ, exiting so the container restarts');
        process.exit(1);
      },
    });
  } else {
    logger.warn('RABBITMQ_URL is not set: running without the event consumer');
  }
}

main().catch(async (err) => {
  logger.fatal({ error: err.stack || String(err) }, 'notifications service failed to start');
  await db.close().catch(() => {});
  process.exit(1);
});
