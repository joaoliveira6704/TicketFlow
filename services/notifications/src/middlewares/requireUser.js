// Every notification endpoint belongs to a user. Traefik forwardAuth sets
// X-User-Id after validating the JWT; a request without it never reached us
// through the gateway, so it is rejected.
import { unauthorized } from '../utils/errors.js';

export function requireUser(req, res, next) {
  if (!req.get('X-User-Id')) {
    req.log.warn('request without X-User-Id');
    return next(unauthorized('UNAUTHENTICATED', 'Missing user identity'));
  }
  return next();
}
