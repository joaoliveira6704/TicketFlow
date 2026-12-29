# users

Registration, login, JWT issuing and verification, profiles and roles for TicketFlow.
Node.js + Express + PostgreSQL. Endpoints, rules and error codes: [`.agents/services.md`](../../.agents/services.md#users) and [`swagger.yaml`](swagger.yaml).

## Run

With the whole platform (recommended):

```bash
docker compose up -d --build        # from the repository root
curl http://localhost:3001/health   # direct port; the gateway is http://localhost/api/users
```

On its own, against the `users-db` container:

```bash
cp .env.example .env                # then set DATABASE_URL to the localhost:5435 line
npm install
npm run dev                         # applies migrations, then listens on PORT
```

Migrations in `src/db/migrations/` run on startup (or `npm run migrate`). Demo users come from
`scripts/seed.sql` (the `users-seed` container); all of them use the password `Password123!`.

## How authentication works

1. `POST /api/users/auth/login` returns a JWT (HS256, 1 hour).
2. The client sends `Authorization: Bearer <token>` to the gateway.
3. Traefik `forwardAuth` calls `GET /api/users/auth/verify`. It checks the token and that the
   user still exists and is active, then returns `X-User-Id` / `X-User-Role` (role from the DB).
4. Traefik copies those headers onto the request it forwards to the target service.

No token: verify answers 200 with no headers, so the request reaches the service as anonymous.

## Tests

```bash
docker compose up -d users-db       # the integration tests need Postgres
npm test
```

- Unit tests (`tests/*.service.test.js`) mock the model and need no database.
- Integration tests (`tests/users.routes.test.js`) use `DATABASE_URL` (default: `localhost:5435`).
  They **empty the `users` table**: run `docker compose up users-seed` afterwards to restore the demo users.

## Layout

```
src/
  app.js / server.js      Express app (no listen) / startup: migrations, listen, shutdown
  config/                 env, Postgres pool, Pino logger
  routes/                 /api/users/auth (public) and /api/users (protected)
  controllers/            input validation (zod) and status codes
  services/               business rules: auth, tokens, user management
  models/                 SQL (the only place that touches the database)
  middlewares/            correlation id, request logs, identity, errors
```
