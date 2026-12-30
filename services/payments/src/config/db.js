import mongoose from 'mongoose';
import { logger } from './logger.js';

mongoose.set('strictQuery', true);

mongoose.connection.on('connected', () => logger.info('MongoDB connected'));
mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
mongoose.connection.on('error', (err) => logger.error({ err }, 'MongoDB connection error'));

export async function connectDb(url) {
  await mongoose.connect(url, {
    serverSelectionTimeoutMS: 5000, // fail fast at startup; Docker restarts the container
    maxPoolSize: 10,
  });
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

export function isDbConnected() {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}
