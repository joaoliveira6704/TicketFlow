// All routes of the Notifications service live under /api/notifications,
// so the gateway needs a single path rule for this service.
import { Router } from 'express';
import docsRoutes from './docs.routes.js';
import notificationRoutes from './notification.routes.js';

const router = Router();

// Docs first: they are public, and /docs must not match /:id
router.use('/api/notifications', docsRoutes);
router.use('/api/notifications', notificationRoutes);

export default router;
