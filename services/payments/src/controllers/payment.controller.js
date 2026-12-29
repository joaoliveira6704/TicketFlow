import { z } from 'zod';
import * as paymentService from '../services/payment.service.js';
import { badRequest } from '../errors/AppError.js';

const createBody = z.object({
  orderId: z.string().uuid(),
  cardNumber: z.string().regex(/^\d{12,19}$/, 'must have 12 to 19 digits').optional(),
}).strict();

function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw badRequest('VALIDATION_ERROR', message);
  }
  return result.data;
}

export async function list(req, res) {
  const payments = await paymentService.listForUser(req.user);
  res.status(200).json(payments);
}

export async function getById(req, res) {
  const payment = await paymentService.getForUser(req.params.id, req.user);
  res.status(200).json(payment);
}

export async function create(req, res) {
  const input = parse(createBody, req.body);
  const payment = await paymentService.createPayment(input, req.user);
  res.status(201).location(`/api/payments/${payment.id}`).json(payment);
}
