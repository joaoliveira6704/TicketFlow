// JSON logs to stdout (see .agents/conventions.md → Logging).
// Every line has timestamp, level, service and message; request logs also carry correlationId.
// Passwords and tokens are never logged: the paths below are replaced by "[redacted]".
import pino from 'pino';
import { env } from './env.js';

export const logger = pino({
  level: process.env.NODE_ENV === 'test' ? 'silent' : env.logLevel,
  base: { service: 'users' },
  messageKey: 'message',
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: {
    // "level": "info" instead of pino's numeric 30
    level: (label) => ({ level: label }),
  },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'currentPassword',
      'newPassword',
      'token',
      '*.password',
      '*.passwordHash',
      '*.token',
    ],
    censor: '[redacted]',
  },
});
