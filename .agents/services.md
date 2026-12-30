# Services

| Service | Owner | Stack | Database | Interfaces |
| --- | --- | --- | --- | --- |
| users | A | Node.js + Express | PostgreSQL | REST |
| events | A | Node.js + Express + Apollo Server | PostgreSQL | REST + GraphQL |
| orders | B | Go + Gin | PostgreSQL | REST |
| tickets | B | Go + Gin | PostgreSQL | REST |
| payments | C | Node.js + Express | MongoDB | REST |
| notifications | C | Node.js + Express | MongoDB | REST + RabbitMQ consumer |

Replace A / B / C with team member names.

## users

Registration, login, JWT issuing and verification, profiles, roles (`customer`, `organizer`, `admin`).

- Passwords hashed with bcrypt (`bcryptjs`, cost 10; 8–72 characters). Email unique and stored lowercase (DB constraint).
- JWT: HS256 with `JWT_SECRET`, 1 hour, claims `sub` (user id), `role`, `email`, `iss: ticketflow-users`. No refresh token.
- Exposes `GET /api/users/auth/verify` for Traefik `forwardAuth`:
  - valid token of an active user → 200 + `X-User-Id`, `X-User-Role` (role read from the DB);
  - no `Authorization` header → 200 with no identity headers (anonymous);
  - bad/expired token, unknown or deactivated user → 401.
- Sign-up always creates a `customer`; only an admin changes roles. Users are deactivated (`active = false`), never deleted. Admins cannot change their own role or status.

| Method + path | Access | Notes |
| --- | --- | --- |
| `POST /api/users/auth/register` | public | 201 + `Location`; 409 `EMAIL_TAKEN` |
| `POST /api/users/auth/login` | public | `{ token, tokenType, expiresIn, user }`; 401 `INVALID_CREDENTIALS` (wrong email or password), 403 `ACCOUNT_DISABLED` |
| `GET /api/users/auth/verify` | gateway | see above |
| `GET` / `PATCH /api/users/me` | logged in | PATCH changes `name` only |
| `PATCH /api/users/me/password` | logged in | 204; 401 `INVALID_CREDENTIALS` if the current password is wrong |
| `GET /api/users` | admin | filters `role`, `active`, `search`, `limit`, `offset` |
| `GET /api/users/{id}` | admin | 404 `USER_NOT_FOUND` |
| `PATCH /api/users/{id}/role` | admin | 403 `CANNOT_MODIFY_SELF` |
| `PATCH /api/users/{id}/status` | admin | `{ active }`; 403 `CANNOT_MODIFY_SELF` |

## events

Venues, events, ticket types (name, price, capacity, available seats), search.

- GraphQL endpoint `/api/events/graphql`: event with venue and ticket availability in one query.
- Ticket types and prices belong here. Orders copies the price Events returns; it never trusts one from the client.
- Internal endpoints, used only by Orders and never routed by the gateway: `POST /internal/reservations` (all items or none) and `DELETE /internal/reservations/{orderId}`. Both are idempotent per order. Seat changes must be atomic:
  `UPDATE ticket_types SET available_seats = available_seats - $n WHERE id = $id AND available_seats >= $n`.
- Publishes `event.updated` when an event changes or is cancelled.

## orders (Go)

Reservations, orders, reservation expiry (10 minutes), sales stats per event.

- Order states: `pending → confirmed | cancelled | expired`, `confirmed → cancelled` (refunded by Payments).
- High concurrency during sales peaks. Never check-then-update; rely on the atomic update in Events.
- A background goroutine expires `pending` orders older than 10 minutes.
- Seats are released through the `seat_releases` table: the release is saved first and retried until Events confirms it, so seats are not lost when Events or Orders is down.
- Without Events no order can be created (503 `EVENTS_UNAVAILABLE`); reading and cancelling orders still work.

## tickets (Go)

Ticket issuing with a unique code (QR), "my tickets", entrance validation.

- Ticket states: `valid → used | cancelled`.
- Every endpoint needs a logged-in user. `GET /api/tickets/{code}` answers 404 unless the caller owns the ticket or is an organizer/admin; only organizers and admins can validate.
- Validation must succeed only once:
  `UPDATE tickets SET status = 'used', used_at = now() WHERE code = $code AND status = 'valid'` (0 rows = reject).

## payments

Simulated payments and refunds.

- `POST /payments` with `orderId`; fetches the amount from Orders; result is random or driven by a test card value.
- Stores the full simulated provider response as a document.

## notifications

Consumes all domain events and records/sends notifications (email simulated or logged). History per user.

## frontend

Static demo app (plain HTML/CSS/JS served by nginx) at `/`, in `frontend/`. It has no logic of its own: it only calls the API through the gateway. Never insert API text as HTML.

## Endpoint conventions (all services)

- Prefix through the gateway: `/api/<service>/...`
- Plural nouns, no verbs: `GET /api/events/{id}`, `POST /api/orders`, `PATCH /api/tickets/{code}/validate` is the only allowed action-style route.
- Status codes: 200 read/update, 201 create (+ `Location`), 204 delete, 400 validation, 401 no/invalid token, 403 wrong role, 404 not found, 409 conflict (sold out, already used).
