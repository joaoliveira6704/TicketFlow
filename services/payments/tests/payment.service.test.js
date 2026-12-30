import { jest, describe, test, expect, beforeAll, beforeEach } from '@jest/globals';

const findById = jest.fn();
const findByUserId = jest.fn();
jest.unstable_mockModule('../src/models/payment.model.js', () => ({
  findById,
  findByUserId,
  hasPaidPayment: jest.fn(),
  create: jest.fn(),
  refundByOrderId: jest.fn(),
  findPendingEvents: jest.fn(),
  removeEvent: jest.fn(),
}));

let paymentService;
beforeAll(async () => {
  paymentService = await import('../src/services/payment.service.js');
});
beforeEach(() => jest.clearAllMocks());

const payment = { id: 'p1', userId: 'u1', orderId: 'o1', amount: 4500, status: 'succeeded' };

describe('payment.service getForUser', () => {
  test('returns the payment to its owner', async () => {
    findById.mockResolvedValue(payment);
    await expect(paymentService.getForUser('p1', { id: 'u1', role: 'customer' })).resolves.toEqual(payment);
  });

  test('lets an admin read any payment', async () => {
    findById.mockResolvedValue(payment);
    await expect(paymentService.getForUser('p1', { id: 'x', role: 'admin' })).resolves.toEqual(payment);
  });

  test('hides other users payments as 404', async () => {
    findById.mockResolvedValue(payment);
    await expect(paymentService.getForUser('p1', { id: 'u2', role: 'customer' })).rejects.toMatchObject({
      status: 404,
      code: 'PAYMENT_NOT_FOUND',
    });
  });

  test('throws 404 when the payment does not exist', async () => {
    findById.mockResolvedValue(null);
    await expect(paymentService.getForUser('nope', { id: 'u1' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('payment.service listForUser', () => {
  test('queries by the user id', async () => {
    findByUserId.mockResolvedValue([payment]);
    await expect(paymentService.listForUser({ id: 'u1' })).resolves.toEqual([payment]);
    expect(findByUserId).toHaveBeenCalledWith('u1');
  });
});
