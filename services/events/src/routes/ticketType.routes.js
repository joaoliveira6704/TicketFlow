// Ticket type URLs -> controller functions. No logic here.
// Mounted at /api/events/:id/ticket-types (see event.routes.js).
import { Router } from 'express';
import * as ticketTypeController from '../controllers/ticketType.controller.js';

const router = Router({ mergeParams: true });

router.get('/', ticketTypeController.list);
router.post('/', ticketTypeController.create);
router.get('/:ticketTypeId', ticketTypeController.getById);
router.patch('/:ticketTypeId', ticketTypeController.update);
router.delete('/:ticketTypeId', ticketTypeController.remove);

export default router;
