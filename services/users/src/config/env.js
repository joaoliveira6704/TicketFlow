// All configuration comes from environment variables (see .env.example).
// Read once here so the rest of the code never touches process.env.

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
};

export const env = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: process.env.DATABASE_URL,
  // Without a secret every token would be forgeable, so refuse to start
  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1h',
  bcryptCost: Number(process.env.BCRYPT_COST) || 10,
  logLevel: process.env.LOG_LEVEL || 'info',
};
