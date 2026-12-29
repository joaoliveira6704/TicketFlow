// Expected, handled errors. The error middleware turns them into { error: { code, message } }.
export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

export const notFound = (code, message) => new AppError(404, code, message);
export const badRequest = (code, message) => new AppError(400, code, message);
export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, 'UNAUTHORIZED', message);
export const conflict = (code, message) => new AppError(409, code, message);
export const unavailable = (code, message) => new AppError(503, code, message);

/** A RabbitMQ message that can never be processed. It goes to the DLQ without a retry. */
export class InvalidMessageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidMessageError';
  }
}
