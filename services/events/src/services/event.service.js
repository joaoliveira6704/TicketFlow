// Business rules for events. No SQL (models) and no req/res (controllers).
import * as eventModel from '../models/event.model.js';
import * as venueModel from '../models/venue.model.js';
import * as ticketTypeModel from '../models/ticketType.model.js';
import { randomUUID } from 'node:crypto';
import {
  badRequest, forbidden, notFound, conflict, unauthorized,
} from '../utils/errors.js';

const UNIQUE_VIOLATION = '23505';
const ONE_PER_DAY_INDEX = 'events_one_per_venue_per_day';

// Statuses anyone can see
const PUBLIC_STATUSES = ['published', 'finished'];

// Rule: allowed manual status changes. published -> finished is only done by the job.
const TRANSITIONS = {
  draft: ['published'],
  published: ['cancelled'],
  finished: [],
  cancelled: [],
};

// Fields that define when/where the event happens
const SCHEDULE_FIELDS = ['startsAt', 'endsAt', 'venueId'];

// ---------- reads ----------

/**
 * @param {object} filters search filters from the controller (q, city, category, venueId, status, from, to, limit, offset)
 * @param {{ id?: string, role: string }} user
 */
export async function listEvents(filters, user) {
  const { status, ...rest } = filters;

  // Rule: admins see everything
  if (user.role === 'admin') {
    return eventModel.findAll({ ...rest, statuses: status ? [status] : undefined });
  }

  // Rule: everyone sees published/finished events
  if (!status) {
    // Organizers also see their own events in any status
    const organizerId = user.role === 'organizer' ? user.id : undefined;
    return eventModel.findAll({ ...rest, statuses: PUBLIC_STATUSES, organizerId });
  }
  if (PUBLIC_STATUSES.includes(status)) {
    return eventModel.findAll({ ...rest, statuses: [status] });
  }

  // Rule: draft/cancelled are only visible to their organizer
  if (user.role === 'organizer' && user.id) {
    return eventModel.findAll({ ...rest, statuses: [status], ownerId: user.id });
  }
  return [];
}

export async function getEvent(id, user) {
  const event = await eventModel.findById(id);
  // Hidden events answer 404, not 403, so their existence isn't leaked
  if (!event || !canViewEvent(event, user)) {
    throw notFound('EVENT_NOT_FOUND', `Event ${id} not found`);
  }
  return event;
}

/** The event, if the caller may change it (its organizer or an admin). */
export async function getManagedEvent(id, user) {
  assertAuthenticated(user);
  const event = await getEvent(id, user);
  assertCanManage(event, user);
  return event;
}

// ---------- writes ----------

export async function createEvent(data, user) {
  // Rule: only organizers and admins create events; the creator is the owner
  assertAuthenticated(user);
  if (!['organizer', 'admin'].includes(user.role)) {
    throw forbidden('FORBIDDEN', 'Only organizers can create events');
  }

  await assertVenueExists(data.venueId);
  assertValidDates(data.startsAt, data.endsAt);
  assertValidCancelUntil(data.cancelUntil, data.startsAt);
  await assertVenueFree(data.venueId, data.startsAt);

  return withBookingGuard(() => eventModel.create({ ...data, organizerId: user.id }));
}

/**
 * Edits fields and/or changes status (publish, cancel).
 * @param {string} id
 * @param {object} changes validated fields from the controller
 * @param {{ id?: string, role: string }} user
 * @param {string} [correlationId] forwarded to the event.updated message
 */
export async function updateEvent(id, changes, user, correlationId = randomUUID()) {
  const event = await getManagedEvent(id, user);

  // Rule: finished and cancelled events are final
  if (!TRANSITIONS[event.status].length) {
    throw conflict('EVENT_CLOSED', `Event is ${event.status} and can't be changed`);
  }

  const statusChanged = changes.status !== undefined && changes.status !== event.status;
  if (statusChanged) assertValidTransition(event.status, changes.status);

  const scheduleChanged = SCHEDULE_FIELDS.some(
    (field) => changes[field] !== undefined && !sameValue(changes[field], event[field]),
  );

  // The values the event will have after this update
  const next = {
    venueId: changes.venueId ?? event.venueId,
    startsAt: changes.startsAt ?? event.startsAt,
    endsAt: changes.endsAt ?? event.endsAt,
  };

  if (scheduleChanged) {
    if (changes.venueId !== undefined) await assertVenueFits(next.venueId, event.id);
    assertValidDates(next.startsAt, next.endsAt);
    await assertVenueFree(next.venueId, next.startsAt, event.id);
  }

  if (scheduleChanged || changes.cancelUntil !== undefined) {
    const cancelUntil = changes.cancelUntil === undefined ? event.cancelUntil : changes.cancelUntil;
    assertValidCancelUntil(cancelUntil, next.startsAt);
  }

  // Rule: an event can only be published while it hasn't started
  if (statusChanged && changes.status === 'published' && new Date(next.startsAt) <= new Date()) {
    throw conflict('EVENT_ALREADY_STARTED', 'Events that already started can\'t be published');
  }

  // Ticket holders of a published event are told about it (a draft has none)
  const announce = event.status === 'published' && (scheduleChanged || statusChanged)
    ? correlationId : undefined;
  const updated = await withBookingGuard(() => eventModel.update(id, changes, {
    onlyWithoutSales: scheduleChanged,
    announce,
  }));
  // Rule: date/venue can't change once seats are reserved or sold
  if (!updated) throw conflict('EVENT_HAS_SALES', 'Dates and venue can\'t change after tickets were sold');
  return updated;
}

export async function deleteEvent(id, user) {
  const event = await getManagedEvent(id, user);

  // Rule: only drafts can be deleted; published events must be cancelled instead
  if (event.status !== 'draft') {
    throw conflict('EVENT_NOT_DRAFT', 'Only draft events can be deleted; cancel it instead');
  }
  await eventModel.remove(id);
}

/**
 * Marks published events whose endsAt has passed as finished. Called by the background job.
 * @returns {Promise<string[]>} ids of the finished events
 */
export async function finishPastEvents() {
  return eventModel.finishPast();
}

// ---------- helpers ----------

/** Rule: published/finished events are public; others only for their organizer or admins. */
export function canViewEvent(event, user) {
  if (PUBLIC_STATUSES.includes(event.status)) return true;
  if (user?.role === 'admin') return true;
  return Boolean(user?.id) && event.organizerId === user.id;
}

function assertAuthenticated(user) {
  if (!user?.id) throw unauthorized('UNAUTHENTICATED', 'Authentication required');
}

// Rule: only the event's organizer (or an admin) can change it
function assertCanManage(event, user) {
  if (user.role === 'admin') return;
  if (event.organizerId !== user.id) {
    throw forbidden('FORBIDDEN', 'You can only manage your own events');
  }
}

function assertValidTransition(from, to) {
  if (!TRANSITIONS[from].includes(to)) {
    throw conflict('INVALID_STATUS_TRANSITION', `Can't change status from ${from} to ${to}`);
  }
}

// Rule: events start in the future and end after they start
function assertValidDates(startsAt, endsAt) {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  if (start <= new Date()) throw badRequest('INVALID_DATES', 'startsAt must be in the future');
  if (end <= start) throw badRequest('INVALID_DATES', 'endsAt must be after startsAt');
}

// Rule: the cancellation deadline can't be after the start. Without one, it is the start.
function assertValidCancelUntil(cancelUntil, startsAt) {
  if (cancelUntil && new Date(cancelUntil) > new Date(startsAt)) {
    throw badRequest('INVALID_DATES', 'cancelUntil must not be after startsAt');
  }
}

async function assertVenueExists(venueId) {
  const venue = await venueModel.findById(venueId);
  if (!venue) throw badRequest('VENUE_NOT_FOUND', `Venue ${venueId} not found`);
}

// Rule: a new venue must have room for the ticket types the event already has
async function assertVenueFits(venueId, eventId) {
  const venue = await venueModel.findById(venueId);
  if (!venue) throw badRequest('VENUE_NOT_FOUND', `Venue ${venueId} not found`);
  const seats = await ticketTypeModel.totalCapacity(eventId);
  if (seats > venue.capacity) {
    throw conflict('VENUE_CAPACITY_EXCEEDED', `The event has ${seats} seats but the venue only holds ${venue.capacity}`);
  }
}

// Rule: one active (draft/published) event per venue per day
async function assertVenueFree(venueId, startsAt, excludeEventId) {
  const existing = await eventModel.findByVenueAndDate(venueId, startsAt, excludeEventId);
  if (existing) throw venueBooked(existing);
}

function venueBooked(existing) {
  return conflict(
    'VENUE_BOOKED',
    'The venue already has an event on that day',
    existing ? { eventId: existing.id, title: existing.title, date: existing.eventDate } : undefined,
  );
}

/**
 * The pre-check above gives a friendly error; the unique index is the real guarantee
 * when two replicas book the same venue and day at the same moment.
 */
async function withBookingGuard(write) {
  try {
    return await write();
  } catch (err) {
    if (err.code === UNIQUE_VIOLATION && err.constraint === ONE_PER_DAY_INDEX) {
      throw venueBooked();
    }
    throw err;
  }
}

function sameValue(a, b) {
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  return a === b;
}
