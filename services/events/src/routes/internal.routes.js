// Service-to-service routes, used only by Orders. They live outside /api, and the
// gateway only routes /api/events, so clients can't reach them.
import { Router } from 'express';
import * as reservationController from '../controllers/reservation.controller.js';

const router = Router();

router.post('/reservations', reservationController.create);
router.delete('/reservations/:orderId', reservationController.remove);

export default router;
