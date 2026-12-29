import { env } from '../config/env.js';
import { getCorrelationId, logger } from '../config/logger.js';
import { notFound, unavailable } from '../errors/AppError.js';

const TIMEOUT_MS = 5000;

const ordersUnavailable = () => unavailable('ORDERS_UNAVAILABLE', 'Orders service is unavailable, try again later');

/**
 * Payments -> Orders, the only synchronous call this service makes.
 * The caller's identity is forwarded, so Orders only returns the user's own orders.
 * @returns {Promise<{ id: string, userId: string, status: string, total: number, expiresAt: string }>}
 */
export async function getOrder(orderId, user) {
  let res;
  let order;
  try {
    res = await fetch(`${env.ordersUrl}/api/orders/${encodeURIComponent(orderId)}`, {
      headers: {
        'X-User-Id': user.id,
        'X-User-Role': user.role,
        'X-Correlation-Id': getCorrelationId() ?? '',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) order = await res.json();
  } catch (err) {
    logger.error({ err, orderId }, 'could not reach Orders');
    throw ordersUnavailable();
  }

  if (res.status === 404) throw notFound('ORDER_NOT_FOUND', 'Order not found');
  if (!res.ok || !Number.isInteger(order?.total)) {
    logger.error({ orderId, statusCode: res.status }, 'unexpected answer from Orders');
    throw ordersUnavailable();
  }
  return order;
}
