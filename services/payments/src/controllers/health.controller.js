import { getHealth } from '../services/health.service.js';

export function health(_req, res) {
  const result = getHealth();
  res.status(result.status === 'ok' ? 200 : 503).json(result);
}
