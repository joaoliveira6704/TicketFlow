// Tags every request with a correlation id so one user action can be followed
// across services and logs. Reuses the caller's id if it sent one, and gives
// the request a child logger that adds it to every line.
import { randomUUID } from 'node:crypto';
import { logger } from '../config/logger.js';

const HEADER = 'X-Correlation-Id';

export function correlationId(req, res, next) {
  const id = req.get(HEADER) || randomUUID();
  req.correlationId = id;
  req.log = logger.child({ correlationId: id });
  res.set(HEADER, id);
  next();
}
