import { isDbConnected } from '../config/db.js';
import { SERVICE_NAME } from '../config/env.js';

export function getHealth() {
  const dbUp = isDbConnected();
  return { status: dbUp ? 'ok' : 'error', service: SERVICE_NAME, db: dbUp ? 'up' : 'down' };
}
