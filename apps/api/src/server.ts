import { createApp } from './app';
import { loadEnv } from './config/env';
import { createLogger } from './lib/logger';

const config = loadEnv();
const logger = createLogger(config.nodeEnv === 'test');

const app = createApp({
  apiKey: config.apiKey,
  requestsLogPath: config.requestsLogPath,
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
    process.exit(0);
  });
}

process.on('SIGINT', () => {
  shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
