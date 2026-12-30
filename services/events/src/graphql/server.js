// Apollo Server, mounted at /api/events/graphql (GET opens the sandbox in a browser).
import { ApolloServer } from '@apollo/server';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { expressMiddleware } from '@as-integrations/express5';
import { typeDefs } from './schema.js';
import { resolvers } from './resolvers.js';
import * as ticketTypeModel from '../models/ticketType.model.js';
import { logger } from '../config/logger.js';
import { currentUser } from '../utils/request.js';

/** Loads the ticket types of all events of a request in one query instead of one per event. */
function createTicketTypeLoader() {
  const cache = new Map();
  let queue = null;
  return {
    load(eventId) {
      if (!cache.has(eventId)) {
        if (!queue) {
          const ids = [];
          queue = { ids, rows: Promise.resolve().then(() => { queue = null; return ticketTypeModel.findByEventIds(ids); }) };
        }
        queue.ids.push(eventId);
        cache.set(eventId, queue.rows.then((rows) => rows.filter((row) => row.eventId === eventId)));
      }
      return cache.get(eventId);
    },
  };
}

const server = new ApolloServer({
  typeDefs,
  resolvers,
  introspection: true,
  includeStacktraceInErrorResponses: false,
  plugins: [ApolloServerPluginLandingPageLocalDefault({ embed: false })],
  formatError(formatted) {
    if (formatted.extensions?.code !== 'INTERNAL_SERVER_ERROR') return formatted;
    // Don't leak SQL or stack details
    logger.error({ error: formatted.message }, 'GraphQL request failed');
    return { ...formatted, message: 'Something went wrong' };
  },
});
await server.start();

export const graphqlMiddleware = expressMiddleware(server, {
  context: async ({ req }) => ({ user: currentUser(req), ticketTypes: createTicketTypeLoader() }),
});
