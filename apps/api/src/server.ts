import { createApp } from './app';
import { loadEnv } from './config/env';
import { createResendEmailSender } from './integrations/email/resend';
import { createLogger } from './lib/logger';
import { createPrismaClient } from './lib/prisma';
import { createAlertsService } from './modules/alerts/alerts.service';

const config = loadEnv();
const logger = createLogger(config.nodeEnv === 'test');
const prisma = createPrismaClient(config.databaseUrl);

const emailSender = createResendEmailSender({
  ...(config.resendApiKey ? { apiKey: config.resendApiKey } : {}),
  from: config.emailFrom,
  nodeEnv: config.nodeEnv,
});

const alertsService = createAlertsService(prisma, emailSender, { logger });

const app = createApp({
  prisma,
  logger,
  emailSender,
  alertsService,
  nodeEnv: config.nodeEnv,
  bolnaWebhookAllowedIps: config.bolnaWebhookAllowedIps,
  ...(config.maintenanceSecret ? { maintenanceSecret: config.maintenanceSecret } : {}),
  ...(config.bolnaWebhookSecret ? { bolnaWebhookSecret: config.bolnaWebhookSecret } : {}),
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
    void alertsService
      .waitForIdle()
      .catch(() => undefined)
      .finally(() => {
        void prisma.$disconnect().finally(() => {
          process.exit(0);
        });
      });
  });
}

process.on('SIGINT', () => {
  shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
