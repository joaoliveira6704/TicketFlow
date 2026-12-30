import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';

// Simulated payment provider. No money moves and nothing leaves this process.

// Test cards always give the same result, which keeps demos and tests predictable.
export const TEST_CARDS = Object.freeze({
  '4242424242424242': { approved: true },
  '4000000000000002': { approved: false, reason: 'card_declined' },
  '4000000000009995': { approved: false, reason: 'insufficient_funds' },
});

function decide(cardNumber) {
  if (cardNumber && TEST_CARDS[cardNumber]) return TEST_CARDS[cardNumber];
  return Math.random() < env.successRate
    ? { approved: true }
    : { approved: false, reason: 'card_declined' };
}

/**
 * @param {{ amount: number, currency: string, cardNumber?: string }} charge amount in cents
 * @returns the provider response, stored as received. Never contains the full card number.
 */
export function charge({ amount, currency, cardNumber }) {
  const { approved, reason } = decide(cardNumber);
  return {
    provider: 'simulated',
    transactionId: `sim_${randomUUID()}`,
    approved,
    ...(reason && { reason }),
    amount,
    currency,
    processedAt: new Date().toISOString(),
  };
}

export function refund() {
  return {
    provider: 'simulated',
    refundId: `sim_re_${randomUUID()}`,
    approved: true,
    processedAt: new Date().toISOString(),
  };
}
