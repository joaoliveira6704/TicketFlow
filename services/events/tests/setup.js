// Runs before every test file. CI sets DATABASE_URL and RABBITMQ_URL (see .github/workflows/tests.yml).
// The tests empty the tables, so there is no default: never point them at the demo database.
process.env.NODE_ENV = 'test';
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Use an empty database: the tests delete everything in it.');
}
