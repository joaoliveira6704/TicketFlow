// Venue URLs -> controller functions. No logic here.
// Mounted at /api/events/venues (see routes/index.js).
import { Router } from 'express';
import * as venueController from '../controllers/venue.controller.js';

const router = Router();

router.get('/', venueController.list);
router.post('/', venueController.create);
router.get('/:id', venueController.getById);
router.patch('/:id', venueController.update);
router.delete('/:id', venueController.remove);
router.get('/:id/availability', venueController.availability);

export default router;
