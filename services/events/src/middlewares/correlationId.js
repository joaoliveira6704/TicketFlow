// Tags every request with a correlation id so one user action can be followed
// across services and logs. Reuses the caller's id if it sent one.
import { randomUUID } from 'node:crypto';

const HEADER = 'X-Correlation-Id';

export function correlationId(req, res, next) {
  const id = req.get(HEADER) || randomUUID();
  req.correlationId = id;
  res.set(HEADER, id);
  next();
}
