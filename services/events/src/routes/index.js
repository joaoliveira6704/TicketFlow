// All routes of the Events service live under /api/events, so the gateway
// needs a single path rule for this service.
import { Router } from 'express';
import venueRoutes from './venue.routes.js';
import eventRoutes from './event.routes.js';

const router = Router();

// Venues first: otherwise GET /api/events/venues would match /api/events/:id
router.use('/api/events/venues', venueRoutes);
router.use('/api/events', eventRoutes);

export default router;
