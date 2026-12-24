import { createApp } from './app';
import { loadEnv } from './config/env';
import { createLogger } from './lib/logger';
import { createPrismaClient } from './lib/prisma';

const config = loadEnv();
const logger = createLogger(config.nodeEnv === 'test');
const prisma = createPrismaClient(config.databaseUrl);

const app = createApp({
  prisma,
  logger,
});

const server = app.listen(config.port, () => {
  logger.info('Hotel receptionist API listening', {
    port: config.port,
    env: config.nodeEnv,
  });
});

function shutdown(signal: string): void {
  logger.info('Shutting down server', { signal });
  server.close(() => {
    void prisma.$disconnect().finally(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => {
  shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
