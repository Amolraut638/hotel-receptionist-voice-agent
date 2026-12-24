import crypto from 'node:crypto';
import { loadDotEnvFiles } from '../config/env';
import { createResendEmailSender } from '../integrations/email/resend';

async function main(): Promise<void> {
  loadDotEnvFiles();

  const to = process.argv[2]?.trim();
  if (!to || !to.includes('@')) {
    console.error('Usage: npm run email:test -- your-email@example.com');
    process.exit(1);
  }

  const sender = createResendEmailSender({
    ...(process.env.RESEND_API_KEY ? { apiKey: process.env.RESEND_API_KEY } : {}),
    from: process.env.EMAIL_FROM ?? 'Hotel Receptionist <onboarding@resend.dev>',
    nodeEnv: 'development',
  });

  const result = await sender.sendEmail({
    to,
    subject: '[HIGH PRIORITY] Hotel Receptionist - Resend Smoke Test',
    text: [
      'Hotel: Sunrise Resort (Sample)',
      'Priority: HIGH',
      'Type: Resend Alert Smoke Test',
      'Summary: This confirms Resend HTTP API alert delivery works from your environment.',
    ].join('\n'),
    idempotencyKey: `smoke-test-${crypto.randomUUID()}`,
  });

  if (!result.ok) {
    console.error(JSON.stringify({ ok: false, error: result.error }));
    process.exit(1);
  }

  console.log(JSON.stringify({ ok: true, messageId: result.messageId, to }));
}

void main();
