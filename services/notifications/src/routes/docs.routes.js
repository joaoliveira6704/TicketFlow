// Swagger UI at /api/notifications/docs and the raw spec at /api/notifications/docs.json.
// Public: the gateway routes /api/notifications/docs without forwardAuth.
import { readFileSync } from 'node:fs';
import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

const spec = YAML.parse(readFileSync(new URL('../../swagger.yaml', import.meta.url), 'utf8'));

const router = Router();

router.get('/docs.json', (req, res) => res.status(200).json(spec));
router.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));

export default router;
