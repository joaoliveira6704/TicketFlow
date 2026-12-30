// One JSON log line per request (pino-http), with the correlation id.
// Levels follow the conventions: info for requests, warn for handled problems (4xx),
// error for failures (5xx).
import { pinoHttp } from 'pino-http';
import { logger } from '../config/logger.js';

// Express rewrites req.url inside mounted routers (/api/events/venues -> /venues);
// originalUrl always has the full path
const fullUrl = (req) => req.originalUrl || req.url;

export const requestLogger = pinoHttp({
  logger,
  genReqId: (req) => req.correlationId,
  customProps: (req) => ({ correlationId: req.correlationId }),
  customLogLevel: (req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
  customErrorMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
  // Keep request logs short: no body, only the headers worth having
  serializers: {
    req: (req) => ({ method: req.method, url: fullUrl(req), userId: req.headers['x-user-id'] }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});
