// Connects the app to the test database and empties it between tests.
import * as db from '../../src/config/db.js';
import { ensureIndexes } from '../../src/models/notification.model.js';

export async function setupDatabase() {
  await db.connect();
  await db.getDb().collection('notifications').deleteMany({});
  await ensureIndexes();
}

export async function clearDatabase() {
  await db.getDb().collection('notifications').deleteMany({});
}

export async function teardownDatabase() {
  await db.close();
}
