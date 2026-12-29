// Single place that reads environment variables. Nothing else reads process.env.
export const SERVICE_NAME = 'payments';

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  mongoUrl: process.env.MONGO_URL,
  rabbitmqUrl: process.env.RABBITMQ_URL,
  ordersUrl: process.env.ORDERS_URL ?? 'http://orders:8080',
  // Chance (0 to 1) that a payment without a test card is approved
  successRate: Number(process.env.PAYMENT_SUCCESS_RATE ?? 0.9),
  logLevel: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
};

export function assertRequiredEnv(names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}
