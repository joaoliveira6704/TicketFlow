import { randomUUID } from 'node:crypto';
import { requestContext } from '../config/logger.js';

export const CORRELATION_HEADER = 'X-Correlation-Id';

// Reads X-Correlation-Id (or creates one), echoes it back and stores it for the logger.
export function correlationId(req, res, next) {
  const id = req.get(CORRELATION_HEADER) || randomUUID();
  req.correlationId = id;
  res.set(CORRELATION_HEADER, id);
  requestContext.run({ correlationId: id }, next);
}
