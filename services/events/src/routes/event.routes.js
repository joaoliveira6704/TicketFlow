// Event URLs -> controller functions. No logic here.
// Mounted at /api/events (see routes/index.js).
import { Router } from 'express';
import * as eventController from '../controllers/event.controller.js';
import ticketTypeRoutes from './ticketType.routes.js';

const router = Router();

router.get('/', eventController.list);
router.post('/', eventController.create);
router.get('/:id', eventController.getById);
router.patch('/:id', eventController.update);
router.delete('/:id', eventController.remove);

router.use('/:id/ticket-types', ticketTypeRoutes);

export default router;
