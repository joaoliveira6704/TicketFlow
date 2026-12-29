// Database access for notifications. No business rules here.
// Documents use a uuid string as _id; the API exposes it as `id`.
import { randomUUID } from 'node:crypto';
import { getDb } from '../config/db.js';

const COLLECTION = 'notifications';
const DUPLICATE_KEY = 11000;

const collection = () => getDb().collection(COLLECTION);

/** Creates the indexes. Safe to call on every start. */
export async function ensureIndexes() {
  await collection().createIndexes([
    // History of one user, newest first
    { key: { userId: 1, createdAt: -1 }, name: 'user_history' },
    // Idempotency: one notification per (RabbitMQ message, user). A redelivered
    // message hits this index instead of notifying the user twice.
    {
      key: { sourceMessageId: 1, userId: 1 },
      name: 'one_per_message_and_user',
      unique: true,
      partialFilterExpression: { sourceMessageId: { $type: 'string' } },
    },
  ]);
}

function toApi(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
}

/**
 * Inserts a notification.
 * @returns {Promise<object|null>} the stored notification, or null when it already
 *   exists for the same sourceMessageId and userId (duplicate message).
 */
export async function insert(data) {
  const doc = { _id: randomUUID(), ...data };
  try {
    await collection().insertOne(doc);
    return toApi(doc);
  } catch (err) {
    if (err.code === DUPLICATE_KEY) return null;
    throw err;
  }
}

export async function findById(id) {
  return toApi(await collection().findOne({ _id: id }));
}

/** The notification already stored for a RabbitMQ message and user, if any. */
export async function findBySourceMessage(sourceMessageId, userId) {
  return toApi(await collection().findOne({ sourceMessageId, userId }));
}

/**
 * @param {{ userId: string, type?: string, read?: boolean, limit: number, offset: number }} filters
 */
export async function findByUser({ userId, type, read, limit, offset }) {
  const query = { userId };
  if (type) query.type = type;
  if (read === true) query.readAt = { $ne: null };
  if (read === false) query.readAt = null;

  const docs = await collection()
    .find(query)
    .sort({ createdAt: -1, _id: 1 })
    .skip(offset)
    .limit(limit)
    .toArray();
  return docs.map(toApi);
}

/** Sets fields and returns the updated notification, or null if it does not exist. */
export async function updateById(id, changes) {
  const doc = await collection().findOneAndUpdate(
    { _id: id },
    { $set: changes },
    { returnDocument: 'after' },
  );
  return toApi(doc);
}

/** @returns {Promise<boolean>} true if something was deleted */
export async function deleteById(id) {
  const result = await collection().deleteOne({ _id: id });
  return result.deletedCount === 1;
}
