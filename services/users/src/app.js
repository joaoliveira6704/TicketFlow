// Builds the Express app and exports it. It does NOT listen on a port:
// server.js starts it, and tests import it directly with Supertest.
import express from 'express';
import routes from './routes/index.js';
import { correlationId } from './middlewares/correlationId.js';
import { requestLogger } from './middlewares/requestLogger.js';
import { identity } from './middlewares/identity.js';
import { notFound } from './middlewares/notFound.js';
import { errorHandler } from './middlewares/errorHandler.js';

const app = express();

app.disable('x-powered-by');
app.use(correlationId); // before the logger, so every log line has the id
app.use(requestLogger);
app.use(express.json());
app.use(identity);

app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

app.use(routes);

// Order matters: these two must stay last
app.use(notFound);
app.use(errorHandler);

export default app;
