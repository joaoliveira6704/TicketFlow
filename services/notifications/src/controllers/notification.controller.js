// HTTP layer for notifications: validate input -> call service -> set status code.
// No business rules (service) and no database access (model).
// Express 5 forwards errors thrown in async handlers to the error handler.
import { z } from 'zod';
import * as notificationService from '../services/notification.service.js';
import { parse, currentUser, requestContext } from '../utils/request.js';

// ---------- input schemas (shape only) ----------

const idParam = z.object({ id: z.string().uuid() });

const listQuery = z.object({
  userId: z.string().uuid().optional(),
  type: z.string().trim().min(1).max(50).optional(),
  read: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const createBody = z.object({
  userId: z.string().uuid(),
  subject: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(2000),
  data: z.record(z.unknown()).optional(),
}).strict();

const updateBody = z.object({
  read: z.boolean(),
}).strict();

// ---------- handlers ----------

// GET /api/notifications
export async function list(req, res) {
  const filters = parse(listQuery, req.query);
  res.status(200).json(await notificationService.listNotifications(filters, currentUser(req)));
}

// GET /api/notifications/:id
export async function getById(req, res) {
  const { id } = parse(idParam, req.params);
  res.status(200).json(await notificationService.getNotification(id, currentUser(req)));
}

// POST /api/notifications
export async function create(req, res) {
  const input = parse(createBody, req.body);
  const notification = await notificationService.createNotification(input, currentUser(req), requestContext(req));
  res.status(201).location(`/api/notifications/${notification.id}`).json(notification);
}

// PATCH /api/notifications/:id
export async function update(req, res) {
  const { id } = parse(idParam, req.params);
  const changes = parse(updateBody, req.body);
  res.status(200).json(await notificationService.updateNotification(id, changes, currentUser(req)));
}

// DELETE /api/notifications/:id
export async function remove(req, res) {
  const { id } = parse(idParam, req.params);
  await notificationService.deleteNotification(id, currentUser(req));
  res.status(204).end();
}
