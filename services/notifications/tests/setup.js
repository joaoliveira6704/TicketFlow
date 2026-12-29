// Runs before every test file. CI sets MONGO_URL and RABBITMQ_URL
// (see .github/workflows/tests.yml); locally a dedicated test database is used.
process.env.LOG_LEVEL ??= 'silent';
process.env.MONGO_URL ??= 'mongodb://localhost:27017/notifications_test';
