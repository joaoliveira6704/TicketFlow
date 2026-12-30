// Protected routes: the caller comes from the gateway headers (see middlewares/identity.js).
// /me routes are registered before /:id so "me" is never read as an id.
import { Router } from 'express';
import * as userController from '../controllers/user.controller.js';
import { requireAuth, requireRole } from '../middlewares/identity.js';

const router = Router();

router.get('/me', requireAuth, userController.getMe);
router.patch('/me', requireAuth, userController.updateMe);
router.delete('/me', requireAuth, userController.removeMe);
router.patch('/me/password', requireAuth, userController.changeMyPassword);

router.get('/', requireRole('admin'), userController.list);
router.get('/:id', requireRole('admin'), userController.getById);
router.patch('/:id/role', requireRole('admin'), userController.changeRole);
router.patch('/:id/status', requireRole('admin'), userController.changeStatus);
router.delete('/:id', requireRole('admin'), userController.remove);

export default router;
