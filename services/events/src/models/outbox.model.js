// Messages waiting to be published to RabbitMQ (see .agents/events.md).
import { withTransaction } from '../config/db.js';

/**
 * Saves event.updated inside the caller's transaction. The customers to notify are the
 * ones holding seats: Events knows them because Orders sends the user when reserving.
 */
export async function enqueueEventUpdated(client, event, correlationId) {
  const { rows } = await client.query(
    `SELECT coalesce(array_agg(DISTINCT user_id::text), '{}') AS user_ids
     FROM reservations WHERE event_id = $1 AND status = 'active'`,
    [event.id],
  );
  const data = {
    eventId: event.id, name: event.title, status: event.status, userIds: rows[0].user_ids,
  };
  await client.query(
    'INSERT INTO outbox (event_type, correlation_id, data) VALUES ($1, $2, $3)',
    ['event.updated', correlationId, data],
  );
}

/**
 * Hands up to `limit` saved messages to `publish`, oldest first, and deletes the published
 * ones. SKIP LOCKED lets several replicas run it at once. A crash after publishing sends a
 * message twice with the same id; consumers skip it.
 */
export function publishPending(publish, limit = 50) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM outbox ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED',
      [limit],
    );
    const done = [];
    let failure = null;
    for (const row of rows) {
      try {
        await publish({
          id: row.message_id,
          type: row.event_type,
          occurredAt: row.occurred_at,
          correlationId: row.correlation_id,
          data: row.data,
        });
        done.push(row.id);
      } catch (err) {
        failure = err; // keep what was already published
        break;
      }
    }
    if (done.length) await client.query('DELETE FROM outbox WHERE id = ANY($1::bigint[])', [done]);
    return { published: done.length, failure };
  });
}
