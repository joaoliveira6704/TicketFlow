// HTTP layer for venues: validate input -> call service -> set status code.
// No business rules (service) and no SQL (model).
import { z } from 'zod';
import * as venueService from '../services/venue.service.js';
import { parse, currentUser } from '../utils/request.js';

// ---------- input schemas (shape only) ----------

const idParam = z.object({ id: z.string().uuid() });

// Also used by the GraphQL resolvers
export const listQuery = z.object({
  city: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const createBody = z.object({
  name: z.string().trim().min(2).max(200),
  address: z.string().trim().min(3).max(300),
  city: z.string().trim().min(2).max(100),
  capacity: z.number().int().positive(),
}).strict();

const updateBody = createBody
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Body must have at least one field');

const availabilityQuery = z.object({
  date: z.string().date(), // YYYY-MM-DD
});

// ---------- handlers ----------

// GET /venues
export async function list(req, res, next) {
  try {
    const filters = parse(listQuery, req.query);
    res.status(200).json(await venueService.listVenues(filters));
  } catch (err) {
    next(err);
  }
}

// GET /venues/:id
export async function getById(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    res.status(200).json(await venueService.getVenue(id));
  } catch (err) {
    next(err);
  }
}

// POST /venues
export async function create(req, res, next) {
  try {
    const data = parse(createBody, req.body);
    const venue = await venueService.createVenue(data, currentUser(req));
    res.status(201).location(`/api/events/venues/${venue.id}`).json(venue);
  } catch (err) {
    next(err);
  }
}

// PATCH /venues/:id
export async function update(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    const changes = parse(updateBody, req.body);
    res.status(200).json(await venueService.updateVenue(id, changes, currentUser(req)));
  } catch (err) {
    next(err);
  }
}

// DELETE /venues/:id
export async function remove(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    await venueService.deleteVenue(id, currentUser(req));
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

// GET /venues/:id/availability?date=YYYY-MM-DD
export async function availability(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    const { date } = parse(availabilityQuery, req.query);
    res.status(200).json(await venueService.checkAvailability(id, date, currentUser(req)));
  } catch (err) {
    next(err);
  }
}
