import { AsyncResource } from 'node:async_hooks';
import { logger } from '../config/logger.js';

// One "info" line per request, written when the response finishes.
export function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on(
    'finish',
    // bind keeps the AsyncLocalStorage context, so the line carries the correlationId
    AsyncResource.bind(() => {
      if (req.path === '/health') return; // health checks every few seconds would flood the logs
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      logger.info(
        { method: req.method, path: req.originalUrl, statusCode: res.statusCode, durationMs },
        'request completed',
      );
    }),
  );
  next();
}
