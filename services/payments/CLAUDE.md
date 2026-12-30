# payments: notes for AI agents

Follow the repository rules in `../../AGENTS.md` and `../../.agents/`. They take precedence over anything else.

- Stack: Node.js 20+ + Express 5, JavaScript (ES modules), MongoDB via Mongoose. Not Bun, not TypeScript.
- Layers: `src/routes → src/controllers → src/services → src/models`. Only `src/models/` touches MongoDB.
- Logging: Pino (`src/config/logger.js`), JSON to stdout, `correlationId` added automatically per request.
- Errors: throw `AppError` (`src/errors/AppError.js`); the error middleware renders `{ "error": { "code", "message" } }`.
- Tests: Jest + Supertest (`npm test`). Integration tests run only when `MONGO_URL` is set.
- Every new endpoint: JSDoc `@openapi` block in the route file + request in `postman/ticketflow.postman_collection.json`.
