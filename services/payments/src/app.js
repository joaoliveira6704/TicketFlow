import express from 'express';
import routes from './routes/index.js';
import { correlationId } from './middlewares/correlationId.js';
import { requestLogger } from './middlewares/requestLogger.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';

// Builds the Express app without connecting to anything, so tests can use it directly.
export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', true); // behind Traefik

  app.use(correlationId);
  app.use(requestLogger);
  app.use(express.json({ limit: '100kb' }));

  app.use(routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
