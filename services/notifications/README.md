# notifications

TicketFlow Notifications service (Node.js + Express + MongoDB).

- Consumes domain events from RabbitMQ and turns each one into a notification for the customer
  (email is simulated: it is written to the log).
- Keeps each user's notification history and exposes it over REST.

## Run

```bash
npm install
cp .env.example .env   # adjust MONGO_URL / RABBITMQ_URL for local use
npm run dev            # or: npm start
```

Without `RABBITMQ_URL` the REST API still works; the consumer is just not started.

## Endpoints

All under `/api/notifications`, all need `X-User-Id` (set by the gateway after it validates the JWT).

| Method | Path | Who | Does |
| --- | --- | --- | --- |
| GET | `/api/notifications` | caller (admin: `?userId=`) | History, newest first. Filters: `type`, `read`, `limit`, `offset` |
| GET | `/api/notifications/{id}` | owner, admin | One notification |
| POST | `/api/notifications` | admin | Send a manual notification |
| PATCH | `/api/notifications/{id}` | owner | `{ "read": true }` marks it read |
| DELETE | `/api/notifications/{id}` | owner, admin | Delete it |
| GET | `/health` | anyone | Health check |

Swagger UI: `/api/notifications/docs` (raw spec: `/api/notifications/docs.json`).

## RabbitMQ

- Exchange `ticketflow.events` (topic), queue `notifications` (durable), dead-letter queue `notifications.dlq`.
- Bound to: `order.created`, `payment.succeeded`, `payment.failed`, `order.cancelled`, `tickets.issued`, `event.updated`.
- Manual ack after the notification is saved. Idempotent: a unique index on
  `(sourceMessageId, userId)` makes a redelivered message a no-op.
- Invalid messages go straight to the DLQ; other failures are retried for about 40 s, then go to the DLQ.
- The payload fields read for each event are listed in `.agents/events.md`.

## Layers

```
src/
  routes/        URL + method -> controller
  controllers/   validate input (zod), call a service, set the status code
  services/      business rules, templates (event -> text), simulated delivery
  models/        MongoDB access
  messaging/     RabbitMQ consumer
  middlewares/   correlation id, request log, identity, errors
  config/        MongoDB connection, Pino logger
```

## Tests

```bash
npm test
```

Uses `MONGO_URL` (default `mongodb://localhost:27017/notifications_test`). The RabbitMQ
end-to-end test runs only when `RABBITMQ_URL` is set, as it is in CI.
