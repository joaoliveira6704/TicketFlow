// The caller, as identified by the gateway. Traefik forwardAuth calls /auth/verify,
// which checks the JWT, and copies its X-User-Id / X-User-Role headers onto the request
// (replacing anything the client sent). No X-User-Id means an anonymous caller.
import { forbidden, unauthorized } from '../utils/errors.js';

export function identity(req, res, next) {
  const id = req.get('X-User-Id');
  req.user = id ? { id, role: req.get('X-User-Role') || 'customer' } : null;
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return next(unauthorized('UNAUTHORIZED', 'Login required'));
  next();
}

/** @param {...string} roles roles allowed through */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized('UNAUTHORIZED', 'Login required'));
    if (!roles.includes(req.user.role)) return next(forbidden('FORBIDDEN', 'You do not have permission for this'));
    next();
  };
}
