// Runs before every test file. CI sets these variables (see .github/workflows/tests.yml);
// the defaults let `npm test` work locally against the users-db container from docker compose.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ||= 'test-secret';
process.env.DATABASE_URL ||= 'postgres://ticketflow:ticketflow@localhost:5435/users';
// Cheapest bcrypt cost: tests hash many passwords and don't need the security
process.env.BCRYPT_COST = '4';
