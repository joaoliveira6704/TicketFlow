import { unauthorized } from '../errors/AppError.js';

// Traefik verifies the JWT (forwardAuth -> Users /auth/verify) and forwards
// X-User-Id and X-User-Role. This middleware only reads them.
export function requireUser(req, _res, next) {
  const id = req.get('X-User-Id');
  if (!id) return next(unauthorized());
  req.user = { id, role: req.get('X-User-Role') ?? 'customer' };
  next();
}
