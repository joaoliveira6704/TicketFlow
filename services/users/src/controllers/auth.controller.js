// HTTP layer for the public auth endpoints: validate input -> call service -> set status code.
import { z } from 'zod';
import * as authService from '../services/auth.service.js';
import { parse } from '../utils/request.js';

// bcrypt only uses the first 72 bytes, so longer passwords would be silently truncated
export const passwordSchema = z.string().min(8).max(72);

const registerBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: passwordSchema,
  name: z.string().trim().min(2).max(100),
}).strict();

const loginBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
}).strict();

// POST /auth/register
export async function register(req, res, next) {
  try {
    const data = parse(registerBody, req.body);
    const user = await authService.register(data);
    req.log.info({ userId: user.id }, 'User registered');
    res.status(201).location(`/api/users/${user.id}`).json(user);
  } catch (err) {
    next(err);
  }
}

// POST /auth/login
export async function login(req, res, next) {
  try {
    const credentials = parse(loginBody, req.body);
    const result = await authService.login(credentials);
    req.log.info({ userId: result.user.id }, 'User logged in');
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

// GET /auth/verify (called by Traefik forwardAuth, not by clients)
export async function verify(req, res, next) {
  try {
    const user = await authService.verify(req.get('Authorization'));
    // Traefik copies these two headers onto the request it forwards.
    // Anonymous: no headers, and Traefik removes any the client tried to send.
    if (user) res.set({ 'X-User-Id': user.id, 'X-User-Role': user.role });
    res.status(200).json(user ? { authenticated: true, ...user } : { authenticated: false });
  } catch (err) {
    next(err);
  }
}
