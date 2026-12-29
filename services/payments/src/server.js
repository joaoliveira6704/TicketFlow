import { createApp } from './app.js';
import { env, assertRequiredEnv } from './config/env.js';
import { connectDb, disconnectDb } from './config/db.js';
import { logger } from './config/logger.js';
import { startMessaging } from './messaging/rabbitmq.js';
import { ensureIndexes } from './models/payment.model.js';
import { startRelay } from './services/outbox.service.js';
import { handleOrderCancelled } from './services/payment.service.js';

async function start() {
  assertRequiredEnv(['MONGO_URL']);
  await connectDb(env.mongoUrl);
  await ensureIndexes();

  const server = createApp().listen(env.port, () => {
    logger.info({ port: env.port }, 'payments service listening');
  });

  let messaging;
  let stopRelay;

  // Docker / Swarm send SIGTERM on stop and on scale down: finish in-flight requests, then close connections
  const shutdown = (signal) => {
    logger.info({ signal }, 'shutting down');
    stopRelay?.();
    server.close(async () => {
      await messaging?.close().catch(() => {});
      await disconnectDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  if (!env.rabbitmqUrl) {
    logger.warn('RABBITMQ_URL is not set: events are saved but not published, and refunds do not run');
    return;
  }
  // If the broker connection drops, exit and let Docker/Swarm restart us.
  // Nothing is lost: our events are in MongoDB and incoming ones wait in the queue.
  messaging = await startMessaging({
    url: env.rabbitmqUrl,
    onOrderCancelled: handleOrderCancelled,
    onConnectionLost: () => {
      logger.error('lost connection to RabbitMQ, exiting so the container restarts');
      process.exit(1);
    },
  });
  stopRelay = startRelay();
}

start().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
