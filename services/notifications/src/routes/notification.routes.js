// Notification URLs -> controller functions. No logic here.
// Mounted at /api/notifications (see routes/index.js).
import { Router } from 'express';
import * as notificationController from '../controllers/notification.controller.js';
import { requireUser } from '../middlewares/requireUser.js';

const router = Router();

router.use(requireUser);

router.get('/', notificationController.list);
router.post('/', notificationController.create);
router.get('/:id', notificationController.getById);
router.patch('/:id', notificationController.update);
router.delete('/:id', notificationController.remove);

export default router;
