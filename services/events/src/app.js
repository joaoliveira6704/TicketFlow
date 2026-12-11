// Builds the Express app and exports it. It does NOT listen on a port:
// server.js starts it, and tests import it directly with Supertest.
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import routes from './routes/index.js';
import { openapiSpec } from './config/swagger.js';
import { correlationId } from './middlewares/correlationId.js';
import { notFound } from './middlewares/notFound.js';
import { errorHandler } from './middlewares/errorHandler.js';

const app = express();

app.disable('x-powered-by');
app.use(express.json());
app.use(correlationId);

app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

// API docs: /api/events/docs through the gateway, /docs as in the conventions
app.get('/api/events/docs.json', (req, res) => res.json(openapiSpec));
app.use('/api/events/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec));

app.use(routes);

// Order matters: these two must stay last
app.use(notFound);
app.use(errorHandler);

export default app;
