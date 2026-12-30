// MongoDB connection. This database belongs only to the Notifications service.
// The database name comes from the path of MONGO_URL (e.g. .../notifications).
import { MongoClient } from 'mongodb';

const DEFAULT_URL = 'mongodb://localhost:27017/notifications';

let client;
let db;

/** Opens the connection. Reads MONGO_URL at call time so tests can set it first. */
export async function connect(url = process.env.MONGO_URL || DEFAULT_URL) {
  // Longer than the election of a new primary (about 10 s), so requests wait instead of failing
  client = new MongoClient(url, { serverSelectionTimeoutMS: 20_000 });
  await client.connect();
  db = client.db();
  return db;
}

/** The connected database. Models call this; it throws if connect() was not called. */
export function getDb() {
  if (!db) throw new Error('Database is not connected');
  return db;
}

export async function close() {
  await client?.close();
  client = undefined;
  db = undefined;
}
