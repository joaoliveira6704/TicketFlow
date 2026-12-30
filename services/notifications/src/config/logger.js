// Shared JSON logger (Pino). Every line has: timestamp, level, service, message,
// and correlationId when it comes from a request or a RabbitMQ message
// (use logger.child({ correlationId }) for that).
import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  base: { service: 'notifications' },
  messageKey: 'message',
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: {
    level: (label) => ({ level: label }),
  },
});
