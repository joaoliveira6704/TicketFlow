// Seat reservations, called only by the Orders service (see routes/internal.routes.js).
import * as reservationModel from '../models/reservation.model.js';
import { conflict, notFound } from '../utils/errors.js';

const REFUSALS = {
  ORDER_RELEASED: () => conflict('ORDER_RELEASED', 'The seats of this order were already released'),
  EVENT_NOT_ON_SALE: () => conflict('EVENT_NOT_ON_SALE', 'The event does not exist or is not on sale'),
  TICKET_TYPE_NOT_FOUND: (id) => notFound('TICKET_TYPE_NOT_FOUND', `Ticket type ${id} not found in this event`),
  SOLD_OUT: (id) => conflict('SOLD_OUT', 'Not enough seats available', { ticketTypeId: id }),
};

/** Holds the seats and returns the price of each item and the cancellation deadline: clients never choose them. */
export async function reserveSeats(input) {
  try {
    const reservation = await reservationModel.reserve(input);
    return { orderId: input.orderId, eventId: input.eventId, ...reservation };
  } catch (err) {
    if (err instanceof reservationModel.ReservationRefused) throw REFUSALS[err.reason](err.ticketTypeId);
    throw err;
  }
}

export function releaseSeats(orderId) {
  return reservationModel.release(orderId);
}
