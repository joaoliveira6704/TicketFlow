// Errors carry their HTTP status so services never touch req/res.
// The error-handler middleware renders them as { "error": { "code", "message" } }.
export class AppError extends Error {
  /**
   * @param {number} status HTTP status code
   * @param {string} code machine-readable code, e.g. NOTIFICATION_NOT_FOUND
   * @param {string} message human-readable message
   * @param {object} [details] optional extra data for the client
   */
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code, message, details) => new AppError(400, code, message, details);
export const unauthorized = (code, message) => new AppError(401, code, message);
export const forbidden = (code, message) => new AppError(403, code, message);
export const notFound = (code, message) => new AppError(404, code, message);

/**
 * A RabbitMQ message that can never be processed (bad JSON, missing fields).
 * The consumer sends it straight to the dead-letter queue instead of retrying.
 */
export class InvalidMessageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidMessageError';
  }
}
