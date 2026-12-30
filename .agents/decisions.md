# Decisions

Short log of architecture decisions. Newest first. Add a row before changing the stack or architecture.

| Date | Decision | Why |
| --- | --- | --- |
| 2026-12-30 | In Swarm, one PostgreSQL cluster (Patroni + etcd + HAProxy) shared by four services, with a database and a login for each; one MongoDB replica set for the other two. *To be confirmed by the team* | Removes the databases as single points of failure. A cluster per service would need 25+ database containers; separate logins keep "a service never reads another's database" enforced. Replaces the separate instances of 2026-11-22 in Swarm only |
| 2026-12-30 | RabbitMQ as a 3-node cluster with quorum queues. *To be confirmed by the team* | The broker was a single point of failure |
| 2026-12-30 | Organizers can set `cancelUntil` on an event; the order keeps the value it had when bought | The report promises cancellation "within the deadline set by the organizer". Copying it means a later change can't take the right away from who already bought |
| 2026-12-30 | Cancelling an event cancels its orders and refunds them (Orders consumes `event.updated`) | Customers were told they would be refunded, but nothing did it |
| 2026-12-30 | Users can delete their account and admins can delete users (hard delete). Replaces "never deleted" of 2026-12-29 | RF03. Orders and tickets keep only the user id; deactivating is still there for blocking someone |
| 2026-12-30 | Clients can only change what is safe in Orders (invoice details), Payments (description) and Tickets (holder name); only failed payments and used or cancelled tickets can be deleted; tickets have no POST | Every service needs CRUD, but amounts, prices and states must never come from a client, and a ticket can't exist without a paid order |
| 2026-12-30 | Demo frontend in plain HTML/CSS/JS on nginx (`frontend/`), behind Traefik at `/`. *To be confirmed by the team* | Lets us show every service in the defense without Postman; no framework or build step to maintain |
| 2026-12-30 | Traefik retries requests that never reached a replica (`retry`, 1 s dial timeout) | Without it, requests sent to a replica that had just died hung until Swarm discovery removed it |
| 2026-12-30 | Events owns ticket types, prices and seats; Orders reserves over REST and releases through a saved, retried `seat_releases` row | One atomic `UPDATE` prevents overselling, prices can't be set by the client, and a crash can't lose seats |
| 2026-12-30 | GraphQL with Apollo Server 6, which needs Node.js 22.18+ (CI moved from 20 to 22) | It is the version whose Express 5 integration is maintained |
| 2026-12-30 | Tickets endpoints need a login; only organizers and admins validate | Anyone could read or use up another person's ticket |
| 2026-12-29 | Customers can cancel paid orders and are refunded | RF12 and RF14: without it a refund only happened when a payment arrived late |
| 2026-12-29 | Payments, Orders and Tickets save their events with the data they describe (outbox) and publish them from there | Saving and publishing are not atomic: a crash in between would, for example, charge the customer without confirming the order |
| 2026-12-29 | `forwardAuth` lets requests with no token through as anonymous (200, no identity headers); bad or expired tokens get 401 | Visitors can browse events without logging in. Safe because Traefik replaces `X-User-*` with what verify returns, so clients cannot fake them; each service decides what anonymous callers may do |
| 2026-12-29 | Users `/auth/verify` looks the user up in the DB on every request; `X-User-Role` comes from the DB, not the token | Deactivation and role changes apply immediately instead of after the token expires (1 h). Cost: Users + users-db are on every request path, covered by 2+ Users replicas |
| 2026-12-29 | One 1-hour access JWT (HS256), no refresh tokens; public sign-up is always `customer`, admins promote; users are deactivated, never deleted | Simple to run and defend; role checks stay meaningful; orders and tickets keep pointing to a real user |
| 2026-11-22 | Orders and Tickets in Go; other services in Node.js | Go handles high concurrency well (sales peaks, entrance validation) and satisfies the "different stack" requirement with Go + PostgreSQL |
| 2026-11-22 | Overselling prevented in the database with atomic `UPDATE ... WHERE` | Goroutines give throughput, not correctness across replicas |
| 2026-11-22 | Postman for the API collection | The course asks for a Postman collection |
| 2026-11-22 | RabbitMQ with one topic exchange | Async bonus requirement; decouples Notifications and Tickets from the purchase path |
| 2026-11-22 | Traefik as API Gateway | Discovers Swarm services automatically, so scaling needs no config change |
| 2026-11-22 | Monorepo, one folder per service | Shared `docker-stack.yml`, Postman collection and CI in one place |
| 2026-11-22 | Database per service (PostgreSQL / MongoDB) | Services stay independent and can scale and fail separately |
