import * as paymentModel from '../models/payment.model.js';
import * as cancelledOrderModel from '../models/cancelledOrder.model.js';
import * as ordersClient from './orders.client.js';
import * as provider from './provider.service.js';
import * as outbox from './outbox.service.js';
import { logger } from '../config/logger.js';
import { conflict, notFound } from '../errors/AppError.js';

const CURRENCY = 'EUR';

export async function listForUser(user) {
  return paymentModel.findByUserId(user.id);
}

// Customers only see their own payments; admins see all.
// 404 (not 403) for someone else's payment, so ids cannot be probed.
export async function getForUser(id, user) {
  const payment = await paymentModel.findById(id);
  if (!payment || (payment.userId !== user.id && user.role !== 'admin')) {
    throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
  }
  return payment;
}

/** Only the description: amount, order and status never come from a client. */
export async function updatePayment(id, { description }, user) {
  await getForUser(id, user);
  const payment = await paymentModel.updateDescription(id, description);
  if (!payment) throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
  return payment;
}

/** Payments that moved money are financial records, so only failed attempts can go. */
export async function deletePayment(id, user) {
  await getForUser(id, user);
  if (!(await paymentModel.removeFailed(id))) {
    throw conflict('PAYMENT_NOT_DELETABLE', 'Only failed payments can be deleted');
  }
  logger.info({ paymentId: id }, 'failed payment deleted');
}

const alreadyPaid = () => conflict('ORDER_ALREADY_PAID', 'This order is already paid');

function assertPayable(order) {
  if (order.status !== 'pending') {
    throw conflict('ORDER_NOT_PAYABLE', `Order is ${order.status}, only pending orders can be paid`);
  }
  if (new Date(order.expiresAt) <= new Date()) {
    throw conflict('ORDER_EXPIRED', 'The reservation expired');
  }
}

/**
 * RF13: pays an order. The amount always comes from Orders, never from the client.
 * A declined card is a normal result: the payment is stored with status "failed".
 * @param {{ orderId: string, cardNumber?: string }} input
 */
export async function createPayment({ orderId, cardNumber }, user) {
  const order = await ordersClient.getOrder(orderId, user);
  // Checked before the order status, so paying twice gives the clearer error
  if (await paymentModel.hasPaidPayment(order.id)) throw alreadyPaid();
  assertPayable(order);

  const response = provider.charge({ amount: order.total, currency: CURRENCY, cardNumber });
  const common = { orderId: order.id, userId: order.userId, amount: order.total };
  const event = response.approved
    ? outbox.buildEvent('payment.succeeded', common)
    : outbox.buildEvent('payment.failed', { ...common, reason: response.reason });

  // The unique index has the last word when two requests pay the same order at once.
  // This is safe because the provider is simulated: a real one would need the charge
  // to carry an idempotency key, or the losing request would still take the money.
  const payment = await paymentModel.create({
    ...common,
    currency: CURRENCY,
    status: response.approved ? 'succeeded' : 'failed',
    cardLast4: cardNumber?.slice(-4),
    providerResponse: response,
    outbox: [event],
  });
  if (!payment) throw alreadyPaid();
  logger.info({ paymentId: payment.id, orderId: order.id, status: payment.status }, 'payment processed');

  // Not awaited: the event is saved, so a slow broker must not delay the customer
  outbox.deliver(event);

  // The order may have been cancelled while we were paying it
  if (response.approved && (await cancelledOrderModel.exists(order.id))) {
    return (await refund(order.id)) ?? paymentModel.findById(payment.id);
  }
  return payment;
}

/**
 * RF14: refunds a cancelled order. Safe to call again for the same order.
 * The cancellation is recorded first and createPayment checks it last, so whichever
 * of the two finishes second sees the other and the refund is never missed.
 */
export async function handleOrderCancelled(orderId) {
  await cancelledOrderModel.record(orderId);
  const payment = await refund(orderId);
  if (!payment) logger.info({ orderId }, 'order cancelled, nothing to refund');
  return payment;
}

async function refund(orderId) {
  const payment = await paymentModel.refundByOrderId(orderId, {
    refundedAt: new Date(),
    reason: 'order_cancelled',
    providerResponse: provider.refund(),
  });
  if (payment) logger.info({ paymentId: payment.id, orderId }, 'payment refunded');
  return payment;
}
