// Any request that no route handled.
import { notFound as notFoundError } from '../utils/errors.js';

export function notFound(req, res, next) {
  next(notFoundError('ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}`));
}
