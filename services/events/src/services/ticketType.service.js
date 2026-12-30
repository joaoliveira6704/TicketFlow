// Business rules for ticket types. No SQL (models) and no req/res (controllers).
import * as ticketTypeModel from '../models/ticketType.model.js';
import { getEvent, getManagedEvent } from './event.service.js';
import { conflict, notFound } from '../utils/errors.js';

const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

// ---------- reads: whoever can see the event can see its ticket types ----------

export async function listTicketTypes(eventId, user) {
  await getEvent(eventId, user);
  return ticketTypeModel.findByEventId(eventId);
}

export async function getTicketType(eventId, id, user) {
  await getEvent(eventId, user);
  return findOrFail(eventId, id);
}

// ---------- writes: the event's organizer or an admin ----------

export async function createTicketType(eventId, data, user) {
  await assertEditable(eventId, user);
  const { ticketType, freeSeats } = await withNameGuard(() => ticketTypeModel.create(eventId, data));
  if (freeSeats !== undefined) throw venueTooSmall(freeSeats);
  return ticketType;
}

/** A new price only affects future orders: reservations keep the price they were made with. */
export async function updateTicketType(eventId, id, changes, user) {
  await assertEditable(eventId, user);
  await findOrFail(eventId, id);
  const { ticketType, freeSeats } = await withNameGuard(() => ticketTypeModel.update(eventId, id, changes));
  if (freeSeats !== undefined) throw venueTooSmall(freeSeats);
  if (!ticketType) {
    throw conflict('CAPACITY_BELOW_RESERVED', 'Capacity can\'t be lower than the seats already reserved');
  }
  return ticketType;
}

export async function deleteTicketType(eventId, id, user) {
  await assertEditable(eventId, user);
  await findOrFail(eventId, id);
  try {
    await ticketTypeModel.remove(eventId, id);
  } catch (err) {
    if (err.code === FK_VIOLATION) {
      throw conflict('TICKET_TYPE_IN_USE', 'Ticket types that were already ordered can\'t be deleted');
    }
    throw err;
  }
}

// ---------- helpers ----------

async function assertEditable(eventId, user) {
  const event = await getManagedEvent(eventId, user);
  if (!['draft', 'published'].includes(event.status)) {
    throw conflict('EVENT_CLOSED', `Event is ${event.status} and can't be changed`);
  }
}

async function findOrFail(eventId, id) {
  const ticketType = await ticketTypeModel.findById(eventId, id);
  if (!ticketType) throw notFound('TICKET_TYPE_NOT_FOUND', `Ticket type ${id} not found`);
  return ticketType;
}

function venueTooSmall(freeSeats) {
  return conflict('VENUE_CAPACITY_EXCEEDED', `The venue only has ${freeSeats} seats left for this event`, { freeSeats });
}

async function withNameGuard(write) {
  try {
    return await write();
  } catch (err) {
    if (err.code === UNIQUE_VIOLATION) {
      throw conflict('TICKET_TYPE_EXISTS', 'The event already has a ticket type with this name');
    }
    throw err;
  }
}
