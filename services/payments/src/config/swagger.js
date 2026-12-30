import path from 'node:path';
import { fileURLToPath } from 'node:url';
import swaggerJsdoc from 'swagger-jsdoc';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'TicketFlow Payments API',
      version: '0.1.0',
      description: 'Simulated payments and refunds. All routes are reached through the gateway at /api/payments.',
    },
    servers: [{ url: '/' }],
    security: [{ bearerAuth: [] }, { gatewayUser: [] }],
  },
  apis: [path.join(root, 'swagger.yaml'), path.join(root, 'src/routes/*.js')],
});
