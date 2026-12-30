// Same role as controllers: validate input -> call the same services as REST.
import { GraphQLScalarType, Kind, GraphQLError } from 'graphql';
import * as eventService from '../services/event.service.js';
import * as venueService from '../services/venue.service.js';
import { listQuery as eventFilters } from '../controllers/event.controller.js';
import { listQuery as venueFilters } from '../controllers/venue.controller.js';
import { AppError } from '../utils/errors.js';
import { parse } from '../utils/request.js';
import { z } from 'zod';

const uuid = z.string().uuid();

const DateTime = new GraphQLScalarType({
  name: 'DateTime',
  serialize: (value) => new Date(value).toISOString(),
  parseValue: (value) => value, // validated by the same zod schema as REST
  parseLiteral: (node) => (node.kind === Kind.STRING ? node.value : null),
});

/** GraphQL sends null for "not set"; the zod schemas expect the key to be missing. */
const withoutNulls = (args) => Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null));

/** Turns our errors into GraphQL errors with the same code. */
async function run(work) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AppError) throw new GraphQLError(err.message, { extensions: { code: err.code } });
    throw err;
  }
}

/** Missing and hidden resources are null, as usual in GraphQL. */
const orNull = (work) => run(async () => {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AppError && err.status === 404) return null;
    throw err;
  }
});

export const resolvers = {
  DateTime,
  Query: {
    events: (_, args, { user }) => run(() => eventService.listEvents(parse(eventFilters, withoutNulls(args)), user)),
    event: (_, { id }, { user }) => orNull(() => eventService.getEvent(parse(uuid, id), user)),
    venues: (_, args) => run(() => venueService.listVenues(parse(venueFilters, withoutNulls(args)))),
    venue: (_, { id }) => orNull(() => venueService.getVenue(parse(uuid, id))),
  },
  Event: {
    ticketTypes: (event, _, { ticketTypes }) => ticketTypes.load(event.id),
    availableSeats: async (event, _, { ticketTypes }) => (
      (await ticketTypes.load(event.id)).reduce((total, type) => total + type.availableSeats, 0)
    ),
  },
  TicketType: {
    soldOut: (type) => type.availableSeats === 0,
  },
};
