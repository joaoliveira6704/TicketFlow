# RabbitMQ events

One topic exchange: `ticketflow.events`. Routing key = event name. Each consumer has its own durable queue bound to the keys it needs.

| Event | Published by | Consumed by | Effect |
| --- | --- | --- | --- |
| `order.created` | orders | notifications | Tell the customer the reservation is held |
| `payment.succeeded` | payments | orders, notifications | Orders confirms the order |
| `payment.failed` | payments | orders, notifications | Orders cancels the order and releases the seats in Events over REST |
| `order.confirmed` | orders | tickets | Tickets issues the tickets |
| `order.cancelled` | orders | payments, tickets, notifications | Payments refunds; Tickets cancels the order's tickets |
| `tickets.issued` | tickets | notifications | Send tickets to the customer |
| `event.updated` | events | notifications, orders | Tell ticket holders the event changed. If it was cancelled, Orders cancels its orders |

## Message envelope

Every message uses the same JSON envelope:

```json
{
  "id": "uuid",
  "type": "order.confirmed",
  "occurredAt": "2026-12-10T18:30:00Z",
  "correlationId": "uuid from the original HTTP request",
  "data": { "orderId": "...", "userId": "...", "items": [] }
}
```

## Payload fields read by Notifications

Notifications builds the message text from `data`. Missing required fields send the message to `notifications.dlq`; optional ones only make the text shorter. Money is in cents (integer).

| Event | Required in `data` | Optional in `data` |
| --- | --- | --- |
| `order.created` | `orderId`, `userId` | `total`, `expiresAt` |
| `payment.succeeded` | `orderId`, `userId` | `amount` |
| `payment.failed` | `orderId`, `userId` | `reason` |
| `order.cancelled` | `orderId`, `userId` | |
| `tickets.issued` | `orderId`, `userId` | `tickets: [{ "code": "..." }]` |
| `event.updated` | `eventId` | `name`, `status`, `userIds` (ticket holders to notify) |

`event.updated` reaches ticket holders only if the publisher lists them in `userIds`: Notifications can't read the Tickets database. Events takes them from its own `reservations` table (users holding seats). Without `userIds` the message is acknowledged and nobody is notified.

## Payment events

`payment.succeeded` and `payment.failed` carry `orderId`, `userId` and `amount` (cents); `payment.failed` adds `reason` (`card_declined` or `insufficient_funds`).

- Payments saves each event together with the payment and retries until RabbitMQ confirms it, so the same event (same `id`) may be published more than once.
- `order.cancelled` must carry `orderId`. Payments refunds the order if it was paid, and ignores it otherwise. Queue: `payments.order-cancelled`.

## Order events

`order.created`, `order.confirmed` and `order.cancelled` carry the same `data`: `orderId`, `userId`, `eventId`, `total` (cents), `expiresAt` and `items: [{ "id", "ticketTypeId", "quantity", "unitPrice" }]`. Tickets needs `eventId` and `items` to issue the tickets.

`order.cancelled` can follow `order.confirmed`, because customers can cancel paid orders. Tickets then cancels the valid tickets of that order (used ones stay used), and issues none if `order.cancelled` arrives first. Queue: `tickets` (dead-letter: `tickets.dlq`).

`tickets.issued` carries `orderId`, `userId`, `eventId` and `tickets: [{ "id", "code", "ticketTypeId" }]`.

Orders consumes `payment.*` from the queue `orders` (dead-letter: `orders.dlq`):

| Order is | `payment.succeeded` | `payment.failed` |
| --- | --- | --- |
| `pending` | becomes `confirmed`, publishes `order.confirmed` | becomes `cancelled`, publishes nothing (nothing to refund) |
| `expired` or `cancelled` | keeps its status, publishes `order.cancelled` so Payments refunds it | ignored |
| `confirmed` | ignored | ignored |

It also consumes `event.updated`. With `status: cancelled`, every `pending` or `confirmed` order of the event becomes `cancelled`, whatever its cancellation deadline, and `order.cancelled` makes Payments refund the paid ones. Other statuses are ignored.

Events are saved in the `outbox` table in the same transaction as the order, then published. Message `id`s and `orderId`s must be UUIDs.

## Rules

- Consumers must be **idempotent**: the same message may arrive twice. Use `id` to skip duplicates.
- Ack only after the work is saved. On error, retry for about 40 s (longer than a database failover), then nack and let it go to a dead-letter queue (`<queue>.dlq`). A message that can never work goes there at once.
- Always forward `correlationId` into logs and into any message you publish as a result.
- Adding a new event: add a row to the table above first.
