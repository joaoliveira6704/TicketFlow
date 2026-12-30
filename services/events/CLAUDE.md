# events: notes for AI agents

Follow the repository rules in `../../AGENTS.md` and `../../.agents/`. They take precedence over anything else.

- Stack: Node.js 22.18+ (Apollo Server 6 needs it) + Express 5, JavaScript (ES modules), PostgreSQL via `pg`. Not Bun, not TypeScript.
- Layers: `src/routes → src/controllers → src/services → src/models`. Only `src/models/` runs SQL. `src/graphql/` resolvers are controllers: they call the same services as REST.
- Seats change only in `src/models/reservation.model.js`, with one atomic `UPDATE ... WHERE available_seats >= n`.
- `/internal/*` is for Orders only and must never get a gateway route.
- Logging: Pino (`src/config/logger.js`). Errors: throw the helpers in `src/utils/errors.js`.
- Migrations: add a numbered file in `src/db/migrations/`, never edit an applied one.
- Tests: Jest + Supertest (`npm test`). They need `DATABASE_URL` and **empty that database**.
