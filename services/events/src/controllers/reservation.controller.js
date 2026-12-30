// HTTP layer for the internal reservations API used by Orders.
import { z } from 'zod';
import * as reservationService from '../services/reservation.service.js';
import { parse } from '../utils/request.js';

const orderParam = z.object({ orderId: z.string().uuid() });

const reserveBody = z.object({
  orderId: z.string().uuid(),
  eventId: z.string().uuid(),
  userId: z.string().uuid(),
  items: z.array(z.object({
    ticketTypeId: z.string().uuid().toLowerCase(),
    quantity: z.number().int().min(1).max(100),
  })).min(1).refine(
    (items) => new Set(items.map((item) => item.ticketTypeId)).size === items.length,
    'Each ticket type may appear only once',
  ),
});

// POST /internal/reservations
export async function create(req, res) {
  const input = parse(reserveBody, req.body);
  res.status(201).json(await reservationService.reserveSeats(input));
}

// DELETE /internal/reservations/:orderId
export async function remove(req, res) {
  const { orderId } = parse(orderParam, req.params);
  await reservationService.releaseSeats(orderId);
  res.status(204).end();
}
