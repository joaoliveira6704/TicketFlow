// Turns every error into the common body: { "error": { "code", "message", "details"? } }.
// Must be the last middleware registered in app.js.
import { AppError } from '../utils/errors.js';

// eslint-disable-next-line no-unused-vars -- Express needs 4 arguments to treat this as an error handler
export function errorHandler(err, req, res, next) {
  if (err instanceof AppError) {
    const body = { code: err.code, message: err.message };
    if (err.details !== undefined) body.details = err.details;
    return res.status(err.status).json({ error: body });
  }

  // Body that is not valid JSON (thrown by express.json())
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } });
  }

  // TODO(later): use the shared Pino logger
  console.error({ message: 'Unhandled error', correlationId: req.correlationId, error: err.stack || String(err) });
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
}
