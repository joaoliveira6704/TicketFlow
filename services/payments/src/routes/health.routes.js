import { Router } from 'express';
import { health } from '../controllers/health.controller.js';

const router = Router();

/**
 * @openapi
 * /health:
 *   get:
 *     tags: [Health]
 *     summary: Liveness and MongoDB connectivity (used by Docker / Swarm health checks)
 *     security: []
 *     responses:
 *       200:
 *         description: Service and database are up
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Health' }
 *       503:
 *         description: Database is down
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Health' }
 */
router.get('/health', health);

export default router;
