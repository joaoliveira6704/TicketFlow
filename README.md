# TicketFlow

Event ticketing platform built with microservices. Organizers publish events, customers buy digital tickets with a QR code, and staff validate them at the venue entrance.

Final project for **Serviços e Interfaces para a Cloud** — Licenciatura em Tecnologias e Desenvolvimento Web, 2026/2027.

## Architecture

```mermaid
flowchart LR
    C[Frontend / Postman] -->|HTTP + JWT| GW[API Gateway - Traefik]
    GW --> U[Users]
    GW --> E[Events]
    GW --> O[Orders]
    GW --> P[Payments]
    GW --> T[Tickets]
    GW --> N[Notifications]
    O -->|REST| E
    P -->|REST| O
    E -->|pub| MQ[(RabbitMQ)]
    O <-->|pub/sub| MQ
    P <-->|pub/sub| MQ
    T <-->|pub/sub| MQ
    MQ -->|sub| N
```

All requests go through the Traefik gateway, which validates the JWT. Each service owns its database. Services talk through REST only in two places (Orders → Events, Payments → Orders); everything else goes through RabbitMQ.

| Service | Stack | Database | Interfaces |
| --- | --- | --- | --- |
| users | Node.js + Express | PostgreSQL | REST |
| events | Node.js + Express + Apollo Server | PostgreSQL | REST + GraphQL |
| orders | Go + Gin | PostgreSQL | REST |
| tickets | Go + Gin | PostgreSQL | REST |
| payments | Node.js + Express | MongoDB | REST |
| notifications | Node.js + Express | MongoDB | REST + RabbitMQ consumer |

## Prerequisites

- Docker 24+ with Docker Compose v2
- Git
- Postman (to run the API collection)
- Optional, only to run tests outside Docker: Node.js 22.18+ and Go 1.27+

## Quick start (local, Docker Compose)

```bash
git clone https://github.com/joaoliveira6704/TicketFlow.git
cd TicketFlow

# create the .env files from the examples
for s in services/*; do cp "$s/.env.example" "$s/.env"; done

docker compose up -d --build
docker compose ps        # all services should be "healthy"
```

Open **http://localhost** for the demo frontend: it has one-click demo logins and exercises every service (see [frontend/README.md](frontend/README.md)). The API is under `http://localhost/api`.

`docker compose up` also runs four one-shot seed containers (`users-seed`, `events-seed`, `orders-seed`, `tickets-seed`). They exit with code 0 and are safe to run again; see [Demo data](#demo-data).

The gateway checks the JWT on every request (Traefik `forwardAuth` → Users), locally as in Swarm. Log in first and send `Authorization: Bearer <token>`; requests without a token are treated as anonymous.

### Demo data

The Users, Events, Orders and Tickets databases share the same fixed UUIDs, so demo orders and tickets point at users and events that really exist.

Demo logins (all with the password `Password123!`):

| Role | Email | User id |
| --- | --- | --- |
| Customer (owns the demo orders and tickets) | `customer@ticketflow.dev` | `00000000-0000-0000-0000-000000000001` |
| Organizer (owns the demo events) | `organizer@ticketflow.dev` | `33333333-3333-4333-8333-333333333333` |
| Admin | `admin@ticketflow.dev` | `44444444-4444-4444-8444-444444444444` |

| Entity | Id |
| --- | --- |
| Event 1 — Jazz Night (music) | `aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa` |
| Event 2 — Comedy Gala (comedy) | `cccccccc-cccc-cccc-cccc-cccccccccccc` |
| Jazz Night ticket types: General, VIP | `bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb`, `dddddddd-dddd-dddd-dddd-dddddddddddd` |
| Confirmed order (with tickets) | `0a000000-0000-4000-8000-000000000002` |
| Seeded ticket code | `TF-DEMO-0001` |

The seeds live in `services/<service>/scripts/seed.sql` and use `ON CONFLICT DO NOTHING`, so they can be applied again without duplicating rows. The Postman `local` environment already uses the seeded ids and demo logins.

> Running the Events seed again moves demo events that are already over to a future date, so they can always be booked.

To rebuild the databases from scratch (deletes all data):

```bash
docker compose down -v
docker compose up -d --build
```

## Deploy on Docker Swarm

```bash
# 1. start a Swarm (single node is enough for the demo)
docker swarm init

# 2. build the images
for s in users events orders tickets payments notifications; do
  docker build -t ticketflow/${s}:latest services/$s
done
docker build -t ticketflow/frontend:latest frontend
docker build -t ticketflow/postgres-ha:latest infra/postgres

# 3. deploy the stack
docker stack deploy -c docker-stack.yml ticketflow

# 4. check it
docker stack services ticketflow
```

Swarm ignores `depends_on`, so some services restart a few times until their database is ready; give the first deploy about a minute. The `*-seed`, `*-migrate` and `mongo-init` services run once and then show `0/1`: that is expected. The demo logins are the same as in Compose.

Stop the Compose version first (`docker compose down`): both use ports 80 and 8080.

> Swarm can't change a config file that is in use. After editing something in `infra/` or a `swagger.yaml`, run `docker stack rm ticketflow`, wait for it to finish, and deploy again. The volumes keep the data.

### High availability

Nothing in the stack runs in a single copy:

| Component | Copies | What happens when one dies |
| --- | --- | --- |
| Traefik, frontend, docs, the six services | 2 each | The other replica answers and Swarm starts a new one |
| PostgreSQL (Patroni) | primary + synchronous replica | The replica is promoted in about 20 s. Requests that need PostgreSQL fail meanwhile |
| etcd (decides who is the PostgreSQL primary) | 3 | The other two keep working |
| MongoDB (replica set) | 3 | A new primary is elected in about 5 s; requests wait for it |
| RabbitMQ (quorum queues) | 3 | Services reconnect to another node; every message is on all three |
| HAProxy (leads to the PostgreSQL primary and to a live RabbitMQ node) | 2 | Services reconnect through the other one |

The four PostgreSQL services share one cluster, but each has its own database and its own login, which can't connect to the others. Payments and Notifications have separate databases in the MongoDB replica set. Compose keeps one container per database, because it is only for development.

**With a single machine, that machine is still a single point of failure**: the copies protect against a crashed container, not against losing the computer. For that, use three Swarm **manager** nodes and:

1. push the images to a registry (e.g. Docker Hub) and update the image names in `docker-stack.yml`, so every node can pull them;
2. have this repository at the same path on every node: the migrations and seeds are mounted from it;
3. pin each cluster node to a machine, so that it finds its volume again after a restart:

```bash
export NODE_1="node.hostname == machine-a"
export NODE_2="node.hostname == machine-b"
export NODE_3="node.hostname == machine-c"
docker stack deploy -c docker-stack.yml ticketflow
```

The passwords in `docker-stack.yml` are for the demo only.

To remove the stack: `docker stack rm ticketflow`.

## Build and run a single service

Every service has its own `Dockerfile` in `services/<service>/`. To build and run one on its own, for example `orders`:

```bash
# build the image (run from the repository root)
docker build -t ticketflow/orders:latest services/orders

# run it, publishing the container port 8080 on localhost:8081
docker run --rm -p 8081:8080 --env-file services/orders/.env ticketflow/orders:latest

# check it
curl http://localhost:8081/api/health
```

The orders image is a multi-stage build: it compiles a static Go binary with `golang:1.27-alpine` and runs it on an empty `scratch` image as a non-root user, with `GIN_MODE=release`.

## URLs

| What | URL |
| --- | --- |
| Frontend | http://localhost |
| API (gateway) | http://localhost/api/... |
| Swagger — all services | http://localhost/api/docs |
| GraphQL (events) | http://localhost/api/events/graphql |
| Traefik dashboard | http://localhost:8080 |
| RabbitMQ management | http://localhost:15672 (guest / guest) |

Everything docs-related is under `/api/docs`: the Swagger UI plus the raw OpenAPI specs
`/api/docs/users.yaml`, `/api/docs/events.yaml`, `/api/docs/orders.yaml`, `/api/docs/tickets.yaml` and `/api/docs/notifications.yaml`.
Payments generates its spec at `/api/payments/docs.json`.

## Try it

```bash
# register
curl -X POST http://localhost/api/users/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Ana","email":"ana@example.com","password":"secret123"}'

# login and keep the token
TOKEN=$(curl -s -X POST http://localhost/api/users/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"ana@example.com","password":"secret123"}' | jq -r .token)

# list events
curl http://localhost/api/events -H "Authorization: Bearer $TOKEN"
```

### Postman

1. Import `postman/ticketflow.postman_collection.json` and an environment from `postman/environments/` (`local` or `swarm`), and select the environment.
2. Run the whole collection (**Run collection**). It logs in, creates its own venue, event and ticket types, buys, pays, validates and refunds tickets, and checks every response, so it can run as often as you like.
3. To send single requests, run folder **1. Users** first: it saves the tokens the other requests use.

Traefik sets `X-User-Id` / `X-User-Role` from the token and ignores the ones a client sends. Folder **9. Gateway security** checks that. The folder **Health (direct ports, local only)** calls the services' own ports, so skip it on Swarm.

From the command line:

```bash
npx newman run postman/ticketflow.postman_collection.json -e postman/environments/local.postman_environment.json
```

## Demo: scaling and fault tolerance

```bash
# scale a service up and down (no config changes needed; Traefik picks up new replicas)
docker service scale ticketflow_orders=5
docker service ps ticketflow_orders
docker service scale ticketflow_orders=2

# simulate a failure: kill one container and watch Swarm replace it
docker ps --filter name=ticketflow_events
docker kill <container-id>
docker service ps ticketflow_events

# requests keep working during the failure: Traefik retries on another replica
curl http://localhost/api/events
```

The databases and the broker can fail too:

```bash
# who is the PostgreSQL primary?
docker exec $(docker ps -q --filter name=ticketflow_postgres-1) patronictl -c /etc/patroni.yml list

# kill it for good (here postgres-1) and ask again: after about 20 s the other one is the leader
docker service scale ticketflow_postgres-1=0
docker exec $(docker ps -q --filter name=ticketflow_postgres-2) patronictl -c /etc/patroni.yml list

# bring it back: it joins as the replica
docker service scale ticketflow_postgres-1=1

# the same with a MongoDB or RabbitMQ node: purchases keep working
docker kill $(docker ps -q --filter name=ticketflow_mongo-1)
docker kill $(docker ps -q --filter name=ticketflow_rabbitmq-1)
```

If Notifications is stopped, purchases still work: its messages wait in RabbitMQ and are processed when it comes back.

## Configuration

Each service reads its config from environment variables. See `services/<service>/.env.example`.

| Variable | Used by | Example |
| --- | --- | --- |
| `PORT` | all | `3000` |
| `DATABASE_URL` | users, events, orders, tickets | `postgres://user:pass@users-db:5432/users` |
| `MONGO_URL` | payments, notifications | `mongodb://payments-db:27017/payments` |
| `RABBITMQ_URL` | events, orders, tickets, payments, notifications | `amqp://guest:guest@rabbitmq:5672` |
| `EVENTS_URL` | orders | `http://events:3000` |
| `ORDERS_URL` | payments | `http://orders:8080` |
| `PAYMENT_SUCCESS_RATE` | payments | `0.9` |
| `JWT_SECRET` | all | `change-me` |
| `LOG_LEVEL` | all | `info` |

## Logging

All services write JSON logs to stdout with a shared `correlationId`, so one request can be followed across services:

```bash
docker service logs ticketflow_orders --follow
docker service logs ticketflow_orders 2>&1 | grep <correlationId>
```

## Tests

Tests run on every push and pull request (`.github/workflows/tests.yml`). To run them locally:

```bash
# Node services
cd services/users && npm install && npm test

# Events tests need PostgreSQL and EMPTY the database in DATABASE_URL: use a separate one
cd services/events && npm install && DATABASE_URL=postgres://... npm test

# Go services (with race detector)
cd services/orders && go test -race ./...
```

## Project structure

```
TicketFlow/
├── .agents/            # context for AI coding agents (see AGENTS.md)
├── .github/workflows/  # CI
├── frontend/           # demo web app (static, nginx)
├── infra/              # Swarm only: Patroni, HAProxy, RabbitMQ and MongoDB cluster config
├── docs/               # report and diagrams
├── postman/            # API collection and environments
├── services/
│   ├── users/          # Node.js
│   ├── events/         # Node.js + GraphQL
│   ├── orders/         # Go
│   ├── tickets/        # Go
│   ├── payments/       # Node.js
│   └── notifications/  # Node.js
├── docker-compose.yml  # local development
├── docker-stack.yml    # Docker Swarm
└── README.md
```

Node services use `src/{routes,controllers,services,models}`; Go services use `internal/{routes,handlers,services,models}`.

## Team

| Name | Responsibilities |
| --- | --- |
| Miguel Neto | users, events, API gateway, GraphQL |
| João Oliveira | orders, tickets, logging |
| Emanuel Gomes | payments, notifications, RabbitMQ, Docker Swarm |

## Documentation

- How the app works, service by service (in Portuguese): [docs/arquitetura.md](docs/arquitetura.md)
- Difficulties and how they were solved (in Portuguese): [docs/dificuldades.md](docs/dificuldades.md)
- First delivery report: [docs/delivery1.md](docs/delivery1.md)
- Architecture decisions and conventions: `.agents/`
