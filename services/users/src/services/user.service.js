// Profiles and user management. Controllers pass the caller (from the gateway headers)
// so every permission rule lives here.
import * as userModel from '../models/user.model.js';
import { checkPassword, hashPassword } from './auth.service.js';
import { forbidden, notFound, unauthorized } from '../utils/errors.js';

/** @typedef {{ id: string, role: string }} Caller */

function requireAdmin(caller) {
  if (caller.role !== 'admin') throw forbidden('FORBIDDEN', 'Only admins can manage users');
}

// An admin changing or deleting their own account could leave nobody able to manage users
function preventSelfChange(id, caller) {
  if (id === caller.id) throw forbidden('CANNOT_MODIFY_SELF', 'Admins cannot change their own role or status, or delete their own account');
}

async function getOrFail(id) {
  const user = await userModel.findById(id);
  if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
  return user;
}

// ---------- the caller's own account ----------

/** @param {Caller} caller */
export async function getMe(caller) {
  const user = await userModel.findById(caller.id);
  // The gateway only lets active, existing users through; this covers direct calls
  if (!user || !user.active) throw unauthorized('UNAUTHORIZED', 'User is not active');
  return userModel.toPublicUser(user);
}

/** @param {Caller} caller @param {{ name: string }} changes */
export async function updateMe(caller, { name }) {
  await getMe(caller);
  const user = await userModel.update(caller.id, { name });
  return userModel.toPublicUser(user);
}

/** @param {Caller} caller @param {{ currentPassword: string, newPassword: string }} data */
export async function changeMyPassword(caller, { currentPassword, newPassword }) {
  const user = await userModel.findById(caller.id);
  if (!user || !user.active) throw unauthorized('UNAUTHORIZED', 'User is not active');
  if (!(await checkPassword(currentPassword, user.passwordHash))) {
    throw unauthorized('INVALID_CREDENTIALS', 'Current password is incorrect');
  }
  await userModel.update(caller.id, { passwordHash: await hashPassword(newPassword) });
}

/**
 * Deletes the personal data for good. Orders and tickets keep only the user id.
 * Tokens already issued stop working at once: the gateway looks the user up on every request.
 * @param {Caller} caller
 */
export async function deleteMe(caller) {
  if (caller.role === 'admin') preventSelfChange(caller.id, caller);
  await getMe(caller);
  await userModel.remove(caller.id);
}

// ---------- admin ----------

/** @param {Caller} caller */
export async function listUsers(filters, caller) {
  requireAdmin(caller);
  const { items, total } = await userModel.list(filters);
  return { items: items.map(userModel.toPublicUser), total, limit: filters.limit, offset: filters.offset };
}

/** @param {string} id @param {Caller} caller */
export async function getUser(id, caller) {
  requireAdmin(caller);
  return userModel.toPublicUser(await getOrFail(id));
}

/** @param {string} id @param {string} role @param {Caller} caller */
export async function changeRole(id, role, caller) {
  requireAdmin(caller);
  preventSelfChange(id, caller);
  await getOrFail(id);
  return userModel.toPublicUser(await userModel.update(id, { role }));
}

/** @param {string} id @param {boolean} active @param {Caller} caller */
export async function changeStatus(id, active, caller) {
  requireAdmin(caller);
  preventSelfChange(id, caller);
  await getOrFail(id);
  return userModel.toPublicUser(await userModel.update(id, { active }));
}

/** @param {string} id @param {Caller} caller */
export async function deleteUser(id, caller) {
  requireAdmin(caller);
  preventSelfChange(id, caller);
  if (!(await userModel.remove(id))) throw notFound('USER_NOT_FOUND', 'User not found');
}
