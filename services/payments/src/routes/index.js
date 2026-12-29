import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { swaggerSpec } from '../config/swagger.js';
import healthRoutes from './health.routes.js';
import paymentRoutes from './payment.routes.js';

const router = Router();

// Outside /api: used by Docker / Swarm health checks
router.use(healthRoutes);

// Swagger UI, reachable through the gateway at /api/payments/docs
router.get('/api/payments/docs.json', (_req, res) => res.json(swaggerSpec));
router.use('/api/payments/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

router.use('/api/payments', paymentRoutes);

export default router;
