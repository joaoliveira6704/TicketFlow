# payments

Simulated payments and refunds for TicketFlow (RF13, RF14). Node.js + Express 5, MongoDB (Mongoose).

## Run

```bash
cp .env.example .env
npm install
npm run dev          # node --watch, reads .env
npm test             # unit tests; integration tests too when MONGO_URL and RABBITMQ_URL are set
                     # (they delete all payments in MONGO_URL: use a test database)
npm run lint
```

With Docker, from the repository root: `docker compose up -d --build payments`.

| What | URL (direct, port 3005) | Through the gateway |
| --- | --- | --- |
| Health | http://localhost:3005/health | — |
| Swagger UI | http://localhost:3005/api/payments/docs | http://localhost/api/payments/docs |
| API | http://localhost:3005/api/payments | http://localhost/api/payments |

Without the gateway, send `X-User-Id` (and optionally `X-User-Role`) yourself; Traefik sets them after verifying the JWT.

## Endpoints

| Method | Path | Does |
| --- | --- | --- |
| POST | `/api/payments` | Pay a pending order: `{ "orderId": "...", "cardNumber": "4242424242424242" }` |
| GET | `/api/payments` | My payments, newest first |
| GET | `/api/payments/{id}` | One payment (owner or admin) |
| PATCH | `/api/payments/{id}` | Change its `description`, nothing else |
| DELETE | `/api/payments/{id}` | Delete a failed payment (409 if it moved money) |

The amount is read from Orders. A declined card answers 201 with `status: "failed"`, and Orders
then cancels the order: the customer needs a new one to try again.

| Test card | Result |
| --- | --- |
| `4242424242424242` | approved |
| `4000000000000002` | `card_declined` |
| `4000000000009995` | `insufficient_funds` |
| any other, or none | random (`PAYMENT_SUCCESS_RATE`) |

## Guarantees

- **No double charge:** a unique index allows one paid payment per order, across all replicas.
- **No lost event:** `payment.*` is saved with the payment and retried until RabbitMQ confirms it.
- **No missed refund:** cancellations are recorded, so one that arrives during a payment still refunds it.

## Layout

```
src/
├── config/        env vars, MongoDB connection, logger, Swagger
├── routes/        URIs + methods, @openapi docs
├── controllers/   input, status codes
├── services/      business rules, simulated provider, Orders client, outbox
├── models/        MongoDB access (only place that uses Mongoose)
├── middlewares/   correlation id, request log, gateway user, errors
├── messaging/     RabbitMQ: publishes payment.*, consumes order.cancelled
├── app.js         Express app (no connections, used by tests)
└── server.js      entry point: connect DB, listen, graceful shutdown
```
