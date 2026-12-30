// HTTP layer for profiles and user management: validate input -> call service -> set status code.
// No business rules (service) and no SQL (model).
import { z } from 'zod';
import * as userService from '../services/user.service.js';
import { parse } from '../utils/request.js';
import { passwordSchema } from './auth.controller.js';

const ROLES = ['customer', 'organizer', 'admin'];

const idParam = z.object({ id: z.string().uuid() });

const listQuery = z.object({
  role: z.enum(ROLES).optional(),
  active: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const updateMeBody = z.object({
  name: z.string().trim().min(2).max(100),
}).strict();

const passwordBody = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
}).strict();

const roleBody = z.object({ role: z.enum(ROLES) }).strict();
const statusBody = z.object({ active: z.boolean() }).strict();

// ---------- the caller's own account ----------

// GET /me
export async function getMe(req, res, next) {
  try {
    res.status(200).json(await userService.getMe(req.user));
  } catch (err) {
    next(err);
  }
}

// PATCH /me
export async function updateMe(req, res, next) {
  try {
    const changes = parse(updateMeBody, req.body);
    res.status(200).json(await userService.updateMe(req.user, changes));
  } catch (err) {
    next(err);
  }
}

// DELETE /me
export async function removeMe(req, res, next) {
  try {
    await userService.deleteMe(req.user);
    req.log.info({ userId: req.user.id }, 'Account deleted by its owner');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

// PATCH /me/password
export async function changeMyPassword(req, res, next) {
  try {
    const data = parse(passwordBody, req.body);
    await userService.changeMyPassword(req.user, data);
    req.log.info({ userId: req.user.id }, 'Password changed');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

// ---------- admin ----------

// GET /
export async function list(req, res, next) {
  try {
    const filters = parse(listQuery, req.query);
    res.status(200).json(await userService.listUsers(filters, req.user));
  } catch (err) {
    next(err);
  }
}

// GET /:id
export async function getById(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    res.status(200).json(await userService.getUser(id, req.user));
  } catch (err) {
    next(err);
  }
}

// PATCH /:id/role
export async function changeRole(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    const { role } = parse(roleBody, req.body);
    const user = await userService.changeRole(id, role, req.user);
    req.log.info({ targetUserId: id, role }, 'User role changed');
    res.status(200).json(user);
  } catch (err) {
    next(err);
  }
}

// PATCH /:id/status
export async function changeStatus(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    const { active } = parse(statusBody, req.body);
    const user = await userService.changeStatus(id, active, req.user);
    req.log.info({ targetUserId: id, active }, 'User status changed');
    res.status(200).json(user);
  } catch (err) {
    next(err);
  }
}

// DELETE /:id
export async function remove(req, res, next) {
  try {
    const { id } = parse(idParam, req.params);
    await userService.deleteUser(id, req.user);
    req.log.info({ targetUserId: id }, 'User deleted');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}
