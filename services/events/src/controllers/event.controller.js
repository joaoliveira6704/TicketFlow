// HTTP layer for events: validate input -> call service -> set status code.
// No business rules (service) and no SQL (model).
import { z } from 'zod';
import * as eventService from '../services/event.service.js';
import { EVENT_CATEGORIES, EVENT_STATUSES } from '../constants/eventCategories.js';
import { parse, currentUser } from '../utils/request.js';

// ---------- input schemas (shape only) ----------

// ISO 8601 with timezone, e.g. 2027-03-14T21:00:00Z or 2027-03-14T21:00:00+00:00
const isoDateTime = z.string().datetime({ offset: true }).transform((value) => new Date(value));

const idParam = z.object({ id: z.string().uuid() });

// Also used by the GraphQL resolvers
export const listQuery = z.object({
  q: z.string().trim().min(1).optional(),
  city: z.string().trim().min(1).optional(),
  category: z.enum(EVENT_CATEGORIES).optional(),
  venueId: z.string().uuid().optional(),
  status: z.enum(EVENT_STATUSES).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const eventFields = {
  venueId: z.string().uuid(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(10).max(5000),
  category: z.enum(EVENT_CATEGORIES),
  startsAt: isoDateTime,
  endsAt: isoDateTime,
  cancelUntil: isoDateTime.nullable().optional(),
};

const createBody = z.object(eventFields).strict();

// Status changes go through PATCH: publish a draft or cancel a published event.
// 'finished' is set only by the background job.
const updateBody = z.object({
  ...eventFields,
  status: z.enum(['published', 'cancelled']),
})
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Body must have at least one field');

// ---------- handlers ----------

// GET /events
export async function list(req, res, next) {
  try {
    const filters = parse(listQuery, req.query);
    res.status(200).json(await eventService.listEvents(filters, currentUser(req)));
  } catch (err) {
    next(err);
  }
}

// GET /events/:id
export async function getById(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    res.status(200).json(await eventService.getEvent(id, currentUser(req)));
  } catch (err) {
    next(err);
  }
}

// POST /events
export async function create(req, res, next) {
  try {
    const data = parse(createBody, req.body);
    const event = await eventService.createEvent(data, currentUser(req));
    res.status(201).location(`/api/events/${event.id}`).json(event);
  } catch (err) {
    next(err);
  }
}

// PATCH /events/:id  (fields and/or { "status": "published" | "cancelled" })
export async function update(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    const changes = parse(updateBody, req.body);
    res.status(200).json(await eventService.updateEvent(id, changes, currentUser(req), req.correlationId));
  } catch (err) {
    next(err);
  }
}

// DELETE /events/:id
export async function remove(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    await eventService.deleteEvent(id, currentUser(req));
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}
