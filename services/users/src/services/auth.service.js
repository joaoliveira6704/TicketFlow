// Registration, login and the token check the gateway runs on every request.
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import * as userModel from '../models/user.model.js';
import * as tokenService from './token.service.js';
import { conflict, forbidden, unauthorized } from '../utils/errors.js';

// Postgres error code for a UNIQUE violation
const UNIQUE_VIOLATION = '23505';

// Compared against when the email does not exist, so a wrong email takes as long
// as a wrong password and response times don't reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export function hashPassword(password) {
  return bcrypt.hash(password, env.bcryptCost);
}

export function checkPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

/**
 * Public sign-up. Always creates a customer: only an admin can change roles.
 * @param {{ email: string, password: string, name: string }} data
 */
export async function register({ email, password, name }) {
  const passwordHash = await hashPassword(password);
  try {
    const user = await userModel.create({ email, passwordHash, name });
    return userModel.toPublicUser(user);
  } catch (err) {
    // The unique constraint is the real guard: two sign-ups racing for the same email
    if (err.code === UNIQUE_VIOLATION) throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
    throw err;
  }
}

/**
 * @param {{ email: string, password: string }} credentials
 * @returns {Promise<{ token: string, tokenType: 'Bearer', expiresIn: number, user: object }>}
 */
export async function login({ email, password }) {
  const user = await userModel.findByEmail(email);
  const ok = await checkPassword(password, user ? user.passwordHash : DUMMY_HASH);

  // Same answer for "no such email" and "wrong password"
  if (!user || !ok) throw unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect');
  // Only said after the password matched, so it doesn't leak to someone guessing
  if (!user.active) throw forbidden('ACCOUNT_DISABLED', 'This account has been deactivated');

  const { token, expiresIn } = tokenService.sign(user);
  return { token, tokenType: 'Bearer', expiresIn, user: userModel.toPublicUser(user) };
}

/**
 * Used by Traefik forwardAuth on every protected request.
 * - No Authorization header: anonymous (returns null), each service decides what anonymous may do.
 * - Bad/expired token, unknown or deactivated user: 401.
 * - Otherwise the identity, with the role read from the database (not the token),
 *   so role changes and deactivation apply immediately.
 * @param {string | undefined} authorization the raw Authorization header
 * @returns {Promise<{ id: string, role: string } | null>}
 */
export async function verify(authorization) {
  if (!authorization) return null;

  const [scheme, token] = authorization.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw unauthorized('INVALID_TOKEN', 'Authorization header must be "Bearer <token>"');
  }

  const payload = tokenService.verify(token);
  const user = await userModel.findById(payload.sub);
  if (!user || !user.active) throw unauthorized('INVALID_TOKEN', 'Token is no longer valid');

  return { id: user.id, role: user.role };
}
