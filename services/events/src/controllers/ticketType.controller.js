// HTTP layer for ticket types: validate input -> call service -> set status code.
// Express 5 forwards errors thrown in async handlers to the error handler.
import { z } from 'zod';
import * as ticketTypeService from '../services/ticketType.service.js';
import { parse, currentUser } from '../utils/request.js';

const MAX_INT = 2_147_483_647;

const eventParam = z.object({ id: z.string().uuid() });
const ticketTypeParams = z.object({ id: z.string().uuid(), ticketTypeId: z.string().uuid() });

const createBody = z.object({
  name: z.string().trim().min(2).max(100),
  price: z.number().int().min(0).max(MAX_INT), // cents
  capacity: z.number().int().positive().max(MAX_INT),
}).strict();

const updateBody = createBody
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Body must have at least one field');

// GET /events/:id/ticket-types
export async function list(req, res) {
  const { id } = parse(eventParam, req.params);
  res.status(200).json(await ticketTypeService.listTicketTypes(id, currentUser(req)));
}

// GET /events/:id/ticket-types/:ticketTypeId
export async function getById(req, res) {
  const { id, ticketTypeId } = parse(ticketTypeParams, req.params);
  res.status(200).json(await ticketTypeService.getTicketType(id, ticketTypeId, currentUser(req)));
}

// POST /events/:id/ticket-types
export async function create(req, res) {
  const { id } = parse(eventParam, req.params);
  const data = parse(createBody, req.body);
  const ticketType = await ticketTypeService.createTicketType(id, data, currentUser(req));
  res.status(201).location(`/api/events/${id}/ticket-types/${ticketType.id}`).json(ticketType);
}

// PATCH /events/:id/ticket-types/:ticketTypeId
export async function update(req, res) {
  const { id, ticketTypeId } = parse(ticketTypeParams, req.params);
  const changes = parse(updateBody, req.body);
  res.status(200).json(await ticketTypeService.updateTicketType(id, ticketTypeId, changes, currentUser(req)));
}

// DELETE /events/:id/ticket-types/:ticketTypeId
export async function remove(req, res) {
  const { id, ticketTypeId } = parse(ticketTypeParams, req.params);
  await ticketTypeService.deleteTicketType(id, ticketTypeId, currentUser(req));
  res.status(204).end();
}
