# Architecture

```mermaid
flowchart LR
    C[Frontend / Postman] -->|HTTP + JWT| GW[API Gateway - Traefik]
    GW --> U[Users]
    GW --> E[Events]
    GW --> O[Orders]
    GW --> P[Payments]
    GW --> T[Tickets]
    GW --> N[Notifications]
    O -->|REST: reserve seats| E
    P -->|REST: get order amount| O
    E -->|pub| MQ[(RabbitMQ)]
    O <-->|pub/sub| MQ
    P <-->|pub/sub| MQ
    T <-->|pub/sub| MQ
    MQ -->|sub| N
```

## Principles

- **Single entry point**: clients only talk to Traefik. Traefik routes by path prefix (`/api/users`, `/api/events`, ...) and checks the JWT with `forwardAuth` to the Users service.
- **Database per service**: each service owns its database. No shared tables, no cross-service queries.
- **Few sync calls**: only two service-to-service REST calls exist (Orders → Events, Payments → Orders). Everything else goes through RabbitMQ so a failing service does not block others.
- **Stateless services**: no session state in memory, so any replica can serve any request. This is what makes scaling with `docker service scale` work.

## Infrastructure

- **Docker Swarm**: all components run as Swarm services on an overlay network.
- **Traefik**: at least 2 replicas; discovers services from Swarm labels, so scaling needs no config change. A `retry` middleware on the entrypoint (1 s dial timeout) sends a request to another replica when one has just died.
- **Frontend**: static files on nginx, served at `/` by the same gateway, so no CORS.
- **RabbitMQ**: durable queues, manual acks, so messages survive a consumer restart. In Swarm, a 3-node cluster with quorum queues (`default_queue_type` in `infra/rabbitmq/rabbitmq.conf`, so services don't declare it).
- **PostgreSQL** (Users, Events, Orders, Tickets): in Swarm, one Patroni cluster (`postgres-1`, `postgres-2`, votes in `etcd-1..3`). Each service has its own database and its own login, which can't connect to the others.
- **MongoDB** (Payments, Notifications): in Swarm, a 3-node replica set (`mongo-1..3`) with a database per service.
- **HAProxy**: `haproxy:5432` always leads to the PostgreSQL primary and `haproxy:5672` to a live RabbitMQ node.
- **Compose** keeps one container per database and broker: it is for development.
- **Health checks**: every service exposes `GET /health`; Swarm restarts unhealthy containers.

## Single points of failure to keep in mind

| Component | Protection | Seen when one node is killed during purchases (single-machine Swarm) |
| --- | --- | --- |
| Gateway and services | 2+ replicas, Traefik retries | no failed requests |
| PostgreSQL | synchronous replica, promoted by Patroni (`ttl` 20 s) | errors for up to about 20 s, no paid order lost |
| MongoDB | replica set | payments wait up to 5 s, none fail |
| RabbitMQ | quorum queues on 3 nodes | no failed requests, no lost message |
| HAProxy | 2 replicas | only the requests in progress fail |

What makes this work in the services, and must be kept:

- Consumers retry a failed message for about 40 s before the dead-letter queue: longer than a failover.
- Services reconnect to RabbitMQ by themselves and have `pool.on('error')` and connection timeouts on their database pools.

With one machine, the machine itself is still a SPOF. The README explains how to spread the clusters over three. Any change to `docker-stack.yml` must keep replicas > 1 for stateless services and explain how stateful ones (DBs, broker) are protected.
