// GraphQL schema (RF09): an event with its venue and ticket availability in one query.
// Read-only: writes go through the REST API.
import { EVENT_CATEGORIES, EVENT_STATUSES } from '../constants/eventCategories.js';

export const typeDefs = `#graphql
  "ISO 8601 date and time, e.g. 2027-03-14T21:00:00.000Z"
  scalar DateTime

  enum Category { ${EVENT_CATEGORIES.join(' ')} }
  enum EventStatus { ${EVENT_STATUSES.join(' ')} }

  type Venue {
    id: ID!
    name: String!
    address: String!
    city: String!
    capacity: Int!
  }

  type TicketType {
    id: ID!
    name: String!
    "Price in cents"
    price: Int!
    capacity: Int!
    availableSeats: Int!
    soldOut: Boolean!
  }

  type Event {
    id: ID!
    organizerId: ID!
    title: String!
    description: String!
    category: Category!
    status: EventStatus!
    startsAt: DateTime!
    endsAt: DateTime!
    "Paid orders can be cancelled until then. Null: until the event starts"
    cancelUntil: DateTime
    venue: Venue!
    ticketTypes: [TicketType!]!
    "Seats still available, all ticket types together"
    availableSeats: Int!
  }

  type Query {
    "Events the caller can see, sorted by start date"
    events(
      q: String, city: String, category: Category, venueId: ID, status: EventStatus
      from: DateTime, to: DateTime, limit: Int = 20, offset: Int = 0
    ): [Event!]!
    "One event, or null when it does not exist or is hidden from the caller"
    event(id: ID!): Event
    venues(city: String, limit: Int = 20, offset: Int = 0): [Venue!]!
    venue(id: ID!): Venue
  }
`;
