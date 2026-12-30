import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';
import { env, SERVICE_NAME } from './env.js';

// Holds per-request context (correlationId) so any layer can log without receiving req.
export const requestContext = new AsyncLocalStorage();

export const logger = pino({
  level: env.logLevel,
  base: { service: SERVICE_NAME },
  messageKey: 'message',
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: {
    level: (label) => ({ level: label }),
  },
  mixin() {
    const store = requestContext.getStore();
    return store ? { correlationId: store.correlationId } : {};
  },
  redact: ['req.headers.authorization', '*.password', '*.token', '*.cardNumber'],
});

export function getCorrelationId() {
  return requestContext.getStore()?.correlationId;
}
