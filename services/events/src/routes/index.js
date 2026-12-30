// All public routes of the Events service live under /api/events, so the gateway
// needs a single path rule for this service.
import { Router } from 'express';
import venueRoutes from './venue.routes.js';
import eventRoutes from './event.routes.js';
import internalRoutes from './internal.routes.js';
import { graphqlMiddleware } from '../graphql/server.js';

const router = Router();

// Fixed paths first: otherwise GET /api/events/venues would match /api/events/:id
router.use('/api/events/graphql', graphqlMiddleware);
router.use('/api/events/venues', venueRoutes);
router.use('/api/events', eventRoutes);

// Not reachable through the gateway
router.use('/internal', internalRoutes);

export default router;
