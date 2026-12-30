# events

Venues, events, ticket types, seat reservations and GraphQL. Node.js + Express + Apollo Server, PostgreSQL.

```bash
npm install
npm run dev      # needs PostgreSQL; see .env.example

# the tests empty the database they use: never point them at the demo one
docker run -d --rm --name events-test-db -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:17-alpine
DATABASE_URL=postgres://test:test@localhost:55432/test npm test
```

| Path | What |
| --- | --- |
| `/api/events`, `/api/events/venues`, `/api/events/{id}/ticket-types` | REST (see `swagger.yaml`) |
| `/api/events/graphql` | GraphQL: queries only. Open it in a browser for the sandbox |
| `/internal/reservations` | Used by Orders to take and give back seats. Not routed by the gateway |
