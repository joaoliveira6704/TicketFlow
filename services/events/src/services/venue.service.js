// Business rules for venues. No SQL (models) and no req/res (controllers).
import * as venueModel from '../models/venue.model.js';
import * as eventModel from '../models/event.model.js';
import {
  forbidden, notFound, conflict, unauthorized,
} from '../utils/errors.js';
import { canViewEvent } from './event.service.js';

const FK_VIOLATION = '23503';

// ---------- reads ----------

export function listVenues(filters) {
  return venueModel.findAll(filters);
}

export async function getVenue(id) {
  const venue = await venueModel.findById(id);
  if (!venue) throw notFound('VENUE_NOT_FOUND', `Venue ${id} not found`);
  return venue;
}

/**
 * Is the venue free on this day? (Rule: one active event per venue per day.)
 * The day stays unavailable even if the caller isn't allowed to see the event holding it.
 * @param {string} venueId
 * @param {string} date YYYY-MM-DD
 * @param {{ id?: string, role: string }} user
 */
export async function checkAvailability(venueId, date, user) {
  await getVenue(venueId);
  const event = await eventModel.findByVenueOnDate(venueId, date);
  if (!event) return { available: true, event: null };

  const visible = canViewEvent(event, user);
  return {
    available: false,
    event: visible ? { id: event.id, title: event.title } : null,
  };
}

// ---------- writes (admin only) ----------

export async function createVenue(data, user) {
  assertAdmin(user);
  return venueModel.create(data);
}

export async function updateVenue(id, changes, user) {
  assertAdmin(user);
  await getVenue(id);
  return venueModel.update(id, changes);
}

export async function deleteVenue(id, user) {
  assertAdmin(user);
  await getVenue(id);

  // Rule: a venue can't be deleted while events use it
  const total = await venueModel.countEvents(id);
  if (total > 0) {
    throw conflict('VENUE_IN_USE', `Venue is used by ${total} event(s)`);
  }

  try {
    await venueModel.remove(id);
  } catch (err) {
    // An event was created for this venue between the check and the delete
    if (err.code === FK_VIOLATION) throw conflict('VENUE_IN_USE', 'Venue is used by an event');
    throw err;
  }
}

// ---------- helpers ----------

function assertAdmin(user) {
  if (!user?.id) throw unauthorized('UNAUTHENTICATED', 'Authentication required');
  if (user.role !== 'admin') throw forbidden('FORBIDDEN', 'Only admins can manage venues');
}
