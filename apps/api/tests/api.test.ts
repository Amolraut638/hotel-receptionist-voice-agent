import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadDotEnvFiles, loadEnv } from '../src/config/env';
import {
  createResendEmailSender,
  type EmailPayload,
  type EmailSender,
  type EmailSendResult,
} from '../src/integrations/email/resend';
import { hashApiKey } from '../src/lib/apiKey';
import { getBookingRefLookupVariants } from '../src/lib/bookingRef';
import {
  formatUtcDateIso,
  getTodayIsoInTimeZone,
  parseIsoDateToUtc,
  validateCheckInAndStay,
} from '../src/lib/dates';
import { createLogger, type Logger } from '../src/lib/logger';
import { calculateStayTotals, paiseToRupees, rupeesToPaise } from '../src/lib/money';
import { hashPassword, verifyPassword } from '../src/lib/password';
import { maskPhone, maskPhonesInText, normalizeIndianPhone } from '../src/lib/phone';
import {
  assertSeparateTestDatabaseUrl,
  createPrismaClient,
  wakePrismaClient,
} from '../src/lib/prisma';
import { createRateLimitMiddleware } from '../src/middleware/rateLimit';
import { parseCookieHeader } from '../src/middleware/staffAuth';
import { type AlertsService, createAlertsService } from '../src/modules/alerts/alerts.service';
import { releaseExpiredBookingHolds } from '../src/modules/bookings/bookingHolds';
import { createBookingsService } from '../src/modules/bookings/bookings.service';
import { renderBolnaToolDefinition } from '../src/scripts/setupBolnaTools';

describe('Unit helpers: dates, money/tax, phone, and env', () => {
  it('validates real calendar dates and IST boundaries without allowing past dates', () => {
    // 2026-12-23T19:00:00Z is 2026-12-24 00:30:00 IST.
    const fixedNow = new Date('2026-12-23T19:00:00.000Z');
    expect(getTodayIsoInTimeZone('Asia/Kolkata', fixedNow)).toBe('2026-12-24');

    expect(parseIsoDateToUtc('2026-02-29')).toBeNull();
    expect(parseIsoDateToUtc('2026-02-31')).toBeNull();
    expect(parseIsoDateToUtc('2026-13-01')).toBeNull();
    expect(parseIsoDateToUtc('2028-02-29')).not.toBeNull();

    const pastInIst = validateCheckInAndStay('2026-12-23', 1, 'Asia/Kolkata', fixedNow);
    expect(pastInIst).toEqual({ valid: false, error: 'Check-in date cannot be in the past' });

    const todayInIst = validateCheckInAndStay('2026-12-24', 2, 'Asia/Kolkata', fixedNow);
    expect(todayInIst.valid).toBe(true);
    if (todayInIst.valid) {
      expect(todayInIst.stayDates.map(formatUtcDateIso)).toEqual(['2026-12-24', '2026-12-25']);
      expect(formatUtcDateIso(todayInIst.checkOutDate)).toBe('2026-12-26');
    }

    const tooFar = validateCheckInAndStay('2028-01-10', 1, 'Asia/Kolkata', fixedNow);
    expect(tooFar.valid).toBe(false);
  });

  it('calculates stay totals in integer paise using only hotel-configured tax settings', () => {
    const noTax = calculateStayTotals(280000, 2, 1, {
      taxEnabled: false,
      taxLabel: null,
      taxRateBps: null,
      taxInclusive: false,
    });
    expect(noTax).toEqual({
      totalBeforeTaxPaise: 560000,
      taxPaise: 0,
      totalAmountPaise: 560000,
      taxConfigured: false,
      taxLabel: null,
      taxInclusive: false,
    });

    const exclusiveTax = calculateStayTotals(280000, 2, 1, {
      taxEnabled: true,
      taxLabel: 'Hotel Tax',
      taxRateBps: 1200,
      taxInclusive: false,
    });
    expect(exclusiveTax).toEqual({
      totalBeforeTaxPaise: 560000,
      taxPaise: 67200,
      totalAmountPaise: 627200,
      taxConfigured: true,
      taxLabel: 'Hotel Tax',
      taxInclusive: false,
    });
    expect(paiseToRupees(exclusiveTax.totalAmountPaise)).toBe(6272);

    const inclusiveTax = calculateStayTotals(280000, 1, 1, {
      taxEnabled: true,
      taxLabel: 'Configured Tax',
      taxRateBps: 1200,
      taxInclusive: true,
    });
    expect(inclusiveTax.totalBeforeTaxPaise + inclusiveTax.taxPaise).toBe(280000);
    expect(inclusiveTax.totalAmountPaise).toBe(280000);
    expect(inclusiveTax.taxConfigured).toBe(true);
  });

  it('normalizes and masks Indian mobile numbers strictly', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('9876543210');
    expect(normalizeIndianPhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizeIndianPhone('09876543210')).toBe('9876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('9876543210');

    expect(normalizeIndianPhone('1234567890')).toBeNull();
    expect(normalizeIndianPhone('0000000000')).toBeNull();
    expect(normalizeIndianPhone('98765')).toBeNull();

    expect(maskPhone('9876543210')).toBe('******3210');
    expect(maskPhonesInText('Please call +91 98765-43210 or 09123456789 or 9876 543 210')).toBe(
      'Please call ******3210 or ******6789 or ******3210',
    );
    expect(rupeesToPaise(2850)).toBe(285000);
    expect(() => rupeesToPaise(-1)).toThrow(/non-negative/);
  });

  it('validates startup env including optional Resend, maintenance, and Bolna webhook settings', () => {
    expect(() => loadEnv({ PORT: '3000' })).toThrow(/DATABASE_URL/);

    const config = loadEnv({
      DATABASE_URL: 'postgresql://user:pass@ep-test-pooler.ap-southeast-1.aws.neon.tech/neondb',
    });
    expect(config).toEqual({
      port: 3000,
      nodeEnv: 'development',
      databaseUrl: 'postgresql://user:pass@ep-test-pooler.ap-southeast-1.aws.neon.tech/neondb',
      emailFrom: 'Hotel Receptionist <onboarding@resend.dev>',
      bolnaWebhookAllowedIps: [],
    });

    const withAlerts = loadEnv({
      DATABASE_URL: 'postgresql://user:pass@ep-test-pooler.ap-southeast-1.aws.neon.tech/neondb',
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'Alerts <alerts@hotel.example>',
      MAINTENANCE_SECRET: 'long-random-maintenance-secret',
      BOLNA_WEBHOOK_SECRET: 'long-random-bolna-webhook-secret',
      BOLNA_WEBHOOK_ALLOWED_IPS: '13.203.39.153, ::ffff:13.126.9.249',
    });
    expect(withAlerts.resendApiKey).toBe('re_test_key');
    expect(withAlerts.emailFrom).toBe('Alerts <alerts@hotel.example>');
    expect(withAlerts.maintenanceSecret).toBe('long-random-maintenance-secret');
    expect(withAlerts.bolnaWebhookSecret).toBe('long-random-bolna-webhook-secret');
    expect(withAlerts.bolnaWebhookAllowedIps).toEqual(['13.203.39.153', '13.126.9.249']);
  });

  it('never hits real Resend when NODE_ENV=test and formats Resend HTTP headers properly via fetchFn', async () => {
    const blockedSender = createResendEmailSender({
      apiKey: 're_real_looking_key',
      from: 'Hotel <alerts@example.com>',
      nodeEnv: 'test',
    });
    const blockedResult = await blockedSender.sendEmail({
      to: 'staff@example.com',
      subject: 'Test',
      text: 'Test',
      idempotencyKey: 'test-key-1',
    });
    expect(blockedResult).toEqual({
      ok: false,
      retryable: false,
      error: 'Real Resend API calls are disabled when NODE_ENV=test',
    });

    const recordedRequests: Array<{ url: string; init: RequestInit }> = [];
    const resolveInputUrl = (input: string | URL | Request): string => {
      if (typeof input === 'string') return input;
      if (input instanceof URL) return input.toString();
      return input.url;
    };
    const mockFetch: typeof fetch = (input, init) => {
      recordedRequests.push({
        url: resolveInputUrl(input),
        init: init ?? {},
      });
      return Promise.resolve(
        new Response(JSON.stringify({ id: 're_msg_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };

    const mockedSender = createResendEmailSender({
      apiKey: 're_test_token',
      from: 'Hotel <alerts@example.com>',
      nodeEnv: 'test',
      fetchFn: mockFetch,
    });
    const okRes = await mockedSender.sendEmail({
      to: 'desk@hotel.example',
      subject: '[URGENT] Sample',
      text: 'Check dashboard',
      idempotencyKey: 'staff-alert-abc',
    });
    expect(okRes).toEqual({ ok: true, messageId: 're_msg_123' });
    expect(recordedRequests).toHaveLength(1);
    const firstReq = recordedRequests[0];
    expect(firstReq?.url).toBe('https://api.resend.com/emails');
    expect(firstReq?.init.headers).toMatchObject({
      Authorization: 'Bearer re_test_token',
      'User-Agent': 'hotel-receptionist-api/1.0',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'staff-alert-abc',
    });

    const rateLimitedSender = createResendEmailSender({
      apiKey: 're_test_token',
      from: 'Hotel <alerts@example.com>',
      nodeEnv: 'test',
      fetchFn: () =>
        Promise.resolve(
          new Response(JSON.stringify({ name: 'rate_limit_exceeded', message: 'Slow down' }), {
            status: 429,
            headers: { 'Retry-After': '12' },
          }),
        ),
    });
    const limitedRes = await rateLimitedSender.sendEmail({
      to: 'desk@hotel.example',
      subject: 'Test',
      text: 'Test',
      idempotencyKey: 'staff-alert-rate',
    });
    expect(limitedRes).toMatchObject({
      ok: false,
      retryable: true,
      retryAfterMs: 12_000,
    });

    const invalidPayloadSender = createResendEmailSender({
      apiKey: 're_test_token',
      from: 'Hotel <alerts@example.com>',
      nodeEnv: 'test',
      fetchFn: () =>
        Promise.resolve(
          new Response(JSON.stringify({ name: 'validation_error', message: 'Bad recipient' }), {
            status: 422,
          }),
        ),
    });
    const invalidRes = await invalidPayloadSender.sendEmail({
      to: 'bad',
      subject: 'Test',
      text: 'Test',
      idempotencyKey: 'staff-alert-422',
    });
    expect(invalidRes).toMatchObject({
      ok: false,
      retryable: false,
    });
  });

  it('hashes and verifies staff passwords with scrypt, parses cookies, and enforces safe dashboard config', async () => {
    const hash1 = await hashPassword('StrongPass!2026');
    const hash2 = await hashPassword('StrongPass!2026');
    expect(hash1).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(hash1).not.toBe(hash2);
    expect(await verifyPassword('StrongPass!2026', hash1)).toBe(true);
    expect(await verifyPassword('WrongPass!2026', hash1)).toBe(false);
    expect(await verifyPassword('StrongPass!2026', 'invalid-format')).toBe(false);

    expect(parseCookieHeader('foo=bar; hr_staff_session=abc123; encoded=a%20b')).toEqual({
      foo: 'bar',
      hr_staff_session: 'abc123',
      encoded: 'a b',
    });

    const repoRoot = path.resolve(__dirname, '../../..');
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'apps', 'dashboard', 'vercel.json'), 'utf8'),
    ) as { rewrites: Array<{ source: string; destination: string }> };
    expect(vercelConfig.rewrites[0]).toEqual({
      source: '/api/dashboard/:path*',
      destination: 'https://hotel-receptionist-api.onrender.com/dashboard/:path*',
    });
    expect(vercelConfig.rewrites[1]).toEqual({
      source: '/(.*)',
      destination: '/index.html',
    });

    const dashboardSrcDir = path.join(repoRoot, 'apps', 'dashboard', 'src');
    const walkFiles = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const fullPath = path.join(dir, entry.name);
        return entry.isDirectory() ? walkFiles(fullPath) : [fullPath];
      });
    for (const filePath of walkFiles(dashboardSrcDir)) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/x-api-key|SEED_SUNRISE|SEED_HIMALAYAN|hotel-api-key/i);
    }

    expect(fs.existsSync(path.join(repoRoot, 'apps', 'api', 'Dockerfile'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, '.dockerignore'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'))).toBe(true);
  });

  it('masks phones, redacts secrets, and handles circular metadata in createLogger', () => {
    const entries: Array<{ level: string; line: string }> = [];
    const maskedLogger = createLogger({
      sink: (level, line) => {
        entries.push({ level, line });
      },
    });

    const circular: Record<string, unknown> = {
      nestedPhone: '+91 98765-43210',
      passwordHash: 'scrypt$secret',
    };
    circular.self = circular;

    maskedLogger.warn('Failed call from 9876543210 using Bearer top-secret-token-123', {
      phone: '9876543210',
      callerPhone: '+91 98111 22334',
      password: 'PlaintextPassword!',
      authorization: 'Bearer header-secret',
      cookie: 'hr_staff_session=rawtoken',
      databaseUrl: 'postgresql://user:supersecret@ep-db.neon.tech/neondb?sslmode=require',
      upstreamError: new Error(
        'Resend key re_secret_123456 failed for 9822233344 at postgresql://db:pw@host/db',
      ),
      circular,
    });

    expect(entries).toHaveLength(1);
    const serialized = entries[0]?.line ?? '';
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    expect(parsed.msg).toBe('Failed call from ******3210 using Bearer [REDACTED]');
    expect(parsed.phone).toBe('******3210');
    expect(parsed.callerPhone).toBe('******2334');
    expect(parsed.password).toBe('[REDACTED]');
    expect(parsed.authorization).toBe('[REDACTED]');
    expect(parsed.cookie).toBe('[REDACTED]');
    expect(parsed.databaseUrl).toBe('[REDACTED]');
    expect(parsed.upstreamError).toEqual({
      name: 'Error',
      message: 'Resend key [REDACTED] failed for ******3344 at postgresql://[REDACTED]',
    });
    expect(parsed.circular).toEqual({
      nestedPhone: '******3210',
      passwordHash: '[REDACTED]',
      self: '[CIRCULAR]',
    });

    expect(serialized).not.toContain('9876543210');
    expect(serialized).not.toContain('98111');
    expect(serialized).not.toContain('98222');
    expect(serialized).not.toContain('PlaintextPassword!');
    expect(serialized).not.toContain('top-secret-token-123');
    expect(serialized).not.toContain('re_secret_123456');
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('rawtoken');
  });

  it('enforces security headers, no-store cache headers, CSRF checks, bounded rate limits, and masked HTTP logs', async () => {
    const httpLogs: string[] = [];
    const lazyOfflinePrisma = new PrismaClient({
      datasources: {
        db: {
          url: 'postgresql://user:pass@ep-unused-offline.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
        },
      },
    });
    const prodLikeApp = createApp({
      prisma: lazyOfflinePrisma,
      logger: createLogger({
        sink: (_level, line) => {
          httpLogs.push(line);
        },
      }),
      nodeEnv: 'production',
      preAuthRateLimitMax: 2,
      webhookRateLimitMax: 2,
      maintenanceRateLimitMax: 2,
      maintenanceSecret: 'step9-maint-secret-123456',
      bolnaWebhookSecret: 'step9-hook-secret-123456',
    });

    const healthRes = await request(prodLikeApp).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['x-powered-by']).toBeUndefined();
    expect(healthRes.headers['x-content-type-options']).toBe('nosniff');
    expect(healthRes.headers['x-frame-options']).toBe('DENY');
    expect(healthRes.headers['referrer-policy']).toBe('no-referrer');
    expect(healthRes.headers['permissions-policy']).toBe(
      'camera=(), microphone=(), geolocation=()',
    );
    expect(healthRes.headers['cross-origin-resource-policy']).toBe('same-site');
    expect(healthRes.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    // Healthy GET /health polls should stay quiet in access logs.
    expect(httpLogs).toHaveLength(0);

    // Cross-site CSRF checks on mutating dashboard routes and Cache-Control: no-store.
    const csrfCrossSite = await request(prodLikeApp)
      .post('/dashboard/auth/login')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ email: 'staff@hotel.test', password: 'pw' });
    expect(csrfCrossSite.status).toBe(403);
    expect(csrfCrossSite.headers['cache-control']).toBe('no-store');

    const csrfCrossOriginFallback = await request(prodLikeApp)
      .post('/dashboard/auth/logout')
      .set('Host', 'hotel-dashboard.vercel.app')
      .set('Origin', 'https://attacker.example');
    expect(csrfCrossOriginFallback.status).toBe(403);

    // Webhook IP rate limiters trigger 429 + Retry-After before hitting DB.
    await request(prodLikeApp)
      .post('/webhooks/bolna')
      .set('x-webhook-secret', 'wrong')
      .send({ id: 'call-1', agent_id: 'a-1' });
    await request(prodLikeApp)
      .post('/webhooks/bolna')
      .set('x-webhook-secret', 'wrong')
      .send({ id: 'call-2', agent_id: 'a-1' });
    const webhookLimited = await request(prodLikeApp)
      .post('/webhooks/bolna')
      .set('x-webhook-secret', 'wrong')
      .send({ id: 'call-3', agent_id: 'a-1' });
    expect(webhookLimited.status).toBe(429);
    expect(Number(webhookLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Maintenance IP rate limiters trigger 429 + Retry-After.
    await request(prodLikeApp).post('/internal/maintenance').set('x-maintenance-secret', 'wrong');
    await request(prodLikeApp).post('/internal/maintenance').set('x-maintenance-secret', 'wrong');
    const maintLimited = await request(prodLikeApp)
      .post('/internal/maintenance')
      .set('x-maintenance-secret', 'wrong');
    expect(maintLimited.status).toBe(429);
    expect(Number(maintLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Pre-auth IP limiter triggers 429 + Retry-After on unauthenticated API floods.
    await request(prodLikeApp).post('/quote').send({ room: 'deluxe' });
    await request(prodLikeApp).post('/quote').send({ room: 'deluxe' });
    const preAuthLimited = await request(prodLikeApp).post('/quote').send({ room: 'deluxe' });
    expect(preAuthLimited.status).toBe(429);
    expect(Number(preAuthLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    expect(httpLogs.length).toBeGreaterThan(0);
    expect(httpLogs.join('\n')).not.toContain('step9-maint-secret-123456');
    expect(httpLogs.join('\n')).not.toContain('step9-hook-secret-123456');

    // Rate limit bucket map stays bounded under high-cardinality IP keys.
    const nextMock = () => undefined;
    const boundedLimiter = createRateLimitMiddleware({
      windowMs: 60_000,
      maxRequests: 1,
      statusCode: 429,
      keyFn: (req) => String(req.headers['x-test-client'] ?? 'default'),
    });
    for (let i = 0; i < 5010; i += 1) {
      const fakeReq = { headers: { 'x-test-client': `client-${String(i)}` }, ip: '1.2.3.4' };
      const fakeRes = {
        setHeader: () => undefined,
        status: () => ({ json: () => undefined }),
      };
      boundedLimiter(
        fakeReq as unknown as Parameters<typeof boundedLimiter>[0],
        fakeRes as unknown as Parameters<typeof boundedLimiter>[1],
        nextMock,
      );
    }

    let recentBlocked = false;
    boundedLimiter(
      { headers: { 'x-test-client': 'client-5009' }, ip: '1.2.3.4' } as unknown as Parameters<
        typeof boundedLimiter
      >[0],
      {
        setHeader: () => undefined,
        status: (code: number) => ({
          json: () => {
            if (code === 429) recentBlocked = true;
          },
        }),
      } as unknown as Parameters<typeof boundedLimiter>[1],
      nextMock,
    );
    expect(recentBlocked).toBe(true);

    let oldestEvictedAndAllowed = false;
    boundedLimiter(
      { headers: { 'x-test-client': 'client-0' }, ip: '1.2.3.4' } as unknown as Parameters<
        typeof boundedLimiter
      >[0],
      {
        setHeader: () => undefined,
        status: () => ({ json: () => undefined }),
      } as unknown as Parameters<typeof boundedLimiter>[1],
      () => {
        oldestEvictedAndAllowed = true;
      },
    );
    expect(oldestEvictedAndAllowed).toBe(true);
  });
});

describe('Step 4-6 HTTP API on Neon test branch', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  const hotelAKey = `step4-hotel-a-${runSuffix}`;
  const hotelBKey = `step4-hotel-b-${runSuffix}`;
  const maintenanceSecret = `maint-secret-${runSuffix}`;
  const bolnaWebhookSecret = `bolna-hook-secret-${runSuffix}`;
  const hotelABolnaAgentId = `agent-a-${runSuffix}`;
  const hotelBBolnaAgentId = `agent-b-${runSuffix}`;
  const fixedNow = new Date('2026-12-23T12:00:00.000Z');
  let clockNow = fixedNow;
  let capturedEmails: EmailPayload[] = [];
  let emailBehavior: (payload: EmailPayload) => Promise<EmailSendResult> = () =>
    Promise.resolve({
      ok: true,
      messageId: `mock-${crypto.randomUUID().slice(0, 8)}`,
    });

  let prisma: ReturnType<typeof createPrismaClient> | undefined;
  let alertsService: AlertsService | undefined;
  let app: ReturnType<typeof createApp> | undefined;
  let hotelAId = '';
  let hotelBId = '';
  let hotelADeluxeId = '';

  const mockEmailSender: EmailSender = {
    async sendEmail(payload) {
      capturedEmails.push(payload);
      return emailBehavior(payload);
    },
  };

  beforeAll(async () => {
    loadDotEnvFiles();
    const testDatabaseUrl = assertSeparateTestDatabaseUrl(
      process.env.TEST_DATABASE_URL,
      process.env.DATABASE_URL,
      process.env.DIRECT_URL,
    );

    prisma = createPrismaClient(testDatabaseUrl);
    await wakePrismaClient(prisma);

    const hotelA = await prisma.hotel.create({
      data: {
        slug: `step4-sunrise-${runSuffix}`,
        name: 'Step 4 Test Hotel A',
        city: 'Udaipur',
        timezone: 'Asia/Kolkata',
        checkInTime: '14:00',
        checkOutTime: '11:00',
        alertEmail: `desk-a-${runSuffix}@sunrisetest.invalid`,
        bolnaAgentId: hotelABolnaAgentId,
        apiKeyHash: hashApiKey(hotelAKey),
        taxEnabled: false,
        bookingHoldMinutes: 15,
      },
    });
    hotelAId = hotelA.id;

    const hotelB = await prisma.hotel.create({
      data: {
        slug: `step4-pine-${runSuffix}`,
        name: 'Step 4 Test Hotel B',
        city: 'Manali',
        timezone: 'Asia/Kolkata',
        checkInTime: '13:00',
        checkOutTime: '10:00',
        alertEmail: `desk-b-${runSuffix}@pinetest.invalid`,
        bolnaAgentId: hotelBBolnaAgentId,
        apiKeyHash: hashApiKey(hotelBKey),
        taxEnabled: true,
        taxLabel: 'Hotel Tax',
        taxRateBps: 1200,
        taxInclusive: false,
        bookingHoldMinutes: 45,
      },
    });
    hotelBId = hotelB.id;

    const deluxe = await prisma.roomType.create({
      data: {
        hotelId: hotelA.id,
        code: 'deluxe',
        name: 'Deluxe Room',
        baseRatePaise: 280000,
        floorRatePaise: 250000,
        bargainStepPaise: 15000,
        totalRooms: 4,
        maxGuests: 2,
      },
    });
    hotelADeluxeId = deluxe.id;

    await prisma.roomType.create({
      data: {
        hotelId: hotelA.id,
        code: 'suite',
        name: 'Suite',
        baseRatePaise: 450000,
        floorRatePaise: 400000,
        bargainStepPaise: 25000,
        totalRooms: 2,
        maxGuests: 4,
      },
    });

    await prisma.roomType.create({
      data: {
        hotelId: hotelB.id,
        code: 'cottage',
        name: 'Pine Cottage',
        baseRatePaise: 500000,
        floorRatePaise: 450000,
        bargainStepPaise: 25000,
        totalRooms: 3,
        maxGuests: 4,
      },
    });

    // Peak override on 2026-12-28 (rate 3400, floor 3000) and closed inventory on 2026-12-31.
    await prisma.roomDailyInventory.createMany({
      data: [
        {
          hotelId: hotelA.id,
          roomTypeId: deluxe.id,
          date: new Date('2026-12-28T00:00:00.000Z'),
          totalRooms: 4,
          bookedRooms: 0,
          ratePaise: 340000,
          floorRatePaise: 300000,
          stepPaise: 20000,
          isClosed: false,
        },
        {
          hotelId: hotelA.id,
          roomTypeId: deluxe.id,
          date: new Date('2026-12-31T00:00:00.000Z'),
          totalRooms: 4,
          bookedRooms: 0,
          ratePaise: 280000,
          floorRatePaise: 250000,
          stepPaise: 15000,
          isClosed: true,
        },
        // Single remaining room on 2027-01-15 for concurrency race test.
        {
          hotelId: hotelA.id,
          roomTypeId: deluxe.id,
          date: new Date('2027-01-15T00:00:00.000Z'),
          totalRooms: 4,
          bookedRooms: 3,
          ratePaise: 280000,
          floorRatePaise: 250000,
          stepPaise: 15000,
          isClosed: false,
        },
      ],
    });

    await prisma.hotelFaq.createMany({
      data: [
        {
          hotelId: hotelA.id,
          topic: 'breakfast',
          keywords: ['breakfast', 'nashta', 'buffet'],
          question: 'When is breakfast served?',
          answer: 'Breakfast at Hotel A is 8:00 AM to 10:30 AM.',
        },
        {
          hotelId: hotelA.id,
          topic: 'pool',
          keywords: ['pool', 'swimming'],
          question: 'Is there a swimming pool?',
          answer: 'Yes, Hotel A has a pool open from 7:00 AM to 7:00 PM.',
        },
        {
          hotelId: hotelB.id,
          topic: 'breakfast',
          keywords: ['breakfast', 'nashta'],
          question: 'When is breakfast served?',
          answer: 'Breakfast at Hotel B is 7:30 AM to 10:00 AM.',
        },
      ],
    });

    alertsService = createAlertsService(prisma, mockEmailSender, {
      logger: createLogger(true),
      now: () => clockNow,
    });

    app = createApp({
      prisma,
      logger: createLogger(true),
      now: () => clockNow,
      emailSender: mockEmailSender,
      alertsService,
      maintenanceSecret,
      bolnaWebhookSecret,
    });
  });

  afterAll(async () => {
    if (alertsService) {
      await alertsService.waitForIdle();
    }
    if (prisma) {
      await prisma.hotel.deleteMany({
        where: { id: { in: [hotelAId, hotelBId].filter((id) => id.length > 0) } },
      });
      await prisma.$disconnect();
    }
  });

  function requireApp() {
    if (!app || !prisma || !alertsService) {
      throw new Error('Test app was not initialized');
    }
    return { app, prisma, alertsService };
  }

  describe('Health, auth, routing, and tenant isolation', () => {
    it('runs API database tests exclusively against the isolated Neon test branch', () => {
      const testUrl = assertSeparateTestDatabaseUrl(
        process.env.TEST_DATABASE_URL,
        process.env.DATABASE_URL,
        process.env.DIRECT_URL,
      );
      expect(testUrl).toBe(process.env.TEST_DATABASE_URL);
      expect(testUrl).not.toBe(process.env.DATABASE_URL);
      expect(testUrl).not.toBe(process.env.DIRECT_URL);
    });

    it('serves GET /health (DB-free) and GET /health/db without auth and rejects missing/wrong API keys', async () => {
      const { app: testApp } = requireApp();

      const health = await request(testApp).get('/health');
      expect(health.status).toBe(200);
      expect(health.body).toEqual({ ok: true });

      const healthDb = await request(testApp).get('/health/db');
      expect(healthDb.status).toBe(200);
      expect(healthDb.body).toEqual({ ok: true, db: 'ok' });

      const missing = await request(testApp).post('/quote').send({});
      expect(missing.status).toBe(401);
      expect(missing.body).toEqual({ error: 'unauthorised' });

      const wrong = await request(testApp).post('/quote').set('x-api-key', 'bad-key').send({});
      expect(wrong.status).toBe(401);
      expect(wrong.body).toEqual({ error: 'unauthorised' });
    });

    it('isolates rooms and quotes strictly per hotel', async () => {
      const { app: testApp } = requireApp();

      const wrongRoom = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'cottage', date: '2026-12-26', nights: 1, guests: 2 });
      expect(wrongRoom.status).toBe(200);
      expect(wrongRoom.body).toEqual({ error: 'Room type must be one of: deluxe, suite' });

      const quoteA = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-26', nights: 1, guests: 2 });
      expect(quoteA.status).toBe(200);
      const { quote_id: quoteAId } = quoteA.body as { quote_id: string };

      // Hotel B cannot bargain or book Hotel A's quote.
      const crossBargain = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id: quoteAId });
      expect(crossBargain.status).toBe(200);
      expect(crossBargain.body).toEqual({ error: 'Get a quote first' });

      const crossBook = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelBKey)
        .send({ quote_id: quoteAId, name: 'Cross Tenant', phone: '9876543210' });
      expect(crossBook.status).toBe(200);
      expect(crossBook.body).toEqual({
        error: 'Need valid quote_id, name and 10 digit Indian phone',
      });
    });

    it('handles unknown routes, malformed JSON, and oversized payloads', async () => {
      const { app: testApp } = requireApp();

      const notFound = await request(testApp).post('/nope').set('x-api-key', hotelAKey).send({});
      expect(notFound.status).toBe(404);

      const badJson = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .set('Content-Type', 'application/json')
        .send('{invalid');
      expect(badJson.status).toBe(400);

      const arrayBody = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .set('Content-Type', 'application/json')
        .send('[]');
      expect(arrayBody.status).toBe(400);

      const tooLarge = await request(testApp)
        .post('/handoff')
        .set('x-api-key', hotelAKey)
        .send({ details: 'x'.repeat(12_000) });
      expect(tooLarge.status).toBe(413);
    });
  });

  describe('Quotes, date validation, date-wise inventory, group handoffs, and hotel tax', () => {
    it('rejects impossible calendar dates, past dates, and invalid numbers', async () => {
      const { app: testApp } = requireApp();

      const feb31 = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-02-31', nights: 1, guests: 1 });
      expect(feb31.body).toEqual({ error: 'Invalid calendar date; use YYYY-MM-DD' });

      const past = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-20', nights: 1, guests: 1 });
      expect(past.body).toEqual({ error: 'Check-in date cannot be in the past' });

      const boolNights = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-25', nights: true, guests: 1 });
      expect(boolNights.body).toEqual({
        error: 'Need valid date (YYYY-MM-DD), nights (1-30), guests and rooms',
      });
    });

    it('uses date-wise rates and respects closed inventory dates', async () => {
      const { app: testApp } = requireApp();

      // 2026-12-28 has peak rate 3400, 2026-12-29 uses base rate 2800 -> average 3100/night.
      const peakQuote = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-28', nights: 2, guests: 2, rooms: 1 });
      expect(peakQuote.status).toBe(200);
      expect(peakQuote.body).toMatchObject({
        available: true,
        rate_per_night: 3100,
        subtotal: 6200,
        tax_configured: false,
        tax_amount: 0,
        total_amount: 6200,
      });
      expect(peakQuote.body).not.toHaveProperty('floor');
      expect(peakQuote.body).not.toHaveProperty('floorRatePaise');

      // Span including closed date 2026-12-31 must report unavailable.
      const closedSpan = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-30', nights: 2, guests: 2, rooms: 1 });
      expect(closedSpan.status).toBe(200);
      expect(closedSpan.body).toMatchObject({ available: false });
    });

    it('requires name and phone for >5 rooms and saves a group_booking handoff in Postgres', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const missingContact = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-26', nights: 2, guests: 12, rooms: 6 });
      expect(missingContact.status).toBe(200);
      expect(missingContact.body).toMatchObject({
        handoff: true,
        needs_contact: true,
        saved: false,
      });

      const withContact = await request(testApp).post('/quote').set('x-api-key', hotelAKey).send({
        room: 'deluxe',
        date: '2026-12-26',
        nights: 2,
        guests: 12,
        rooms: 6,
        name: 'Rohan Mehta',
        phone: '+91 98765 01234',
      });
      expect(withContact.status).toBe(200);
      expect(withContact.body).toMatchObject({
        handoff: true,
        saved: true,
      });
      expect((withContact.body as { say: string }).say).toContain('NOT confirmed');

      const handoffId = (withContact.body as { handoff_id: string }).handoff_id;
      const savedHandoff = await db.handoff.findUniqueOrThrow({ where: { id: handoffId } });
      expect(savedHandoff.hotelId).toBe(hotelAId);
      expect(savedHandoff.category).toBe('group_booking');
      expect(savedHandoff.priority).toBe('HIGH');
      expect(savedHandoff.callerPhone).toBe('9876501234');
    });

    it('applies hotel-configured tax on quotes and updates totals during bargaining', async () => {
      const { app: testApp } = requireApp();

      // Hotel B: cottage base 5000, floor 4500, step 250, taxRateBps 1200 (12% exclusive).
      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelBKey)
        .send({ room: 'cottage', date: '2026-12-26', nights: 2, guests: 2, rooms: 1 });
      expect(quoteRes.body).toMatchObject({
        available: true,
        rate_per_night: 5000,
        subtotal: 10000,
        tax_configured: true,
        tax_label: 'Hotel Tax',
        tax_amount: 1200,
        total_amount: 11200,
      });
      const { quote_id } = quoteRes.body as { quote_id: string };

      const bargain1 = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id });
      expect(bargain1.body).toMatchObject({
        rate_per_night: 4750,
        subtotal: 9500,
        tax_amount: 1140,
        total_amount: 10640,
        final: false,
      });

      const bargain2 = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id });
      expect(bargain2.body).toMatchObject({
        rate_per_night: 4500,
        subtotal: 9000,
        tax_amount: 1080,
        total_amount: 10080,
        final: true,
      });

      // Floor protection: never drops below 4500.
      const bargain3 = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id });
      expect(bargain3.body).toMatchObject({
        rate_per_night: 4500,
        final: true,
      });
      expect(bargain3.body).not.toHaveProperty('floor');
    });

    it('rejects expired quotes on bargain and booking', async () => {
      const { app: testApp } = requireApp();

      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'suite', date: '2027-01-05', nights: 1, guests: 2 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      try {
        // Advance virtual clock by 31 minutes past the 30-minute quote TTL.
        clockNow = new Date(fixedNow.getTime() + 31 * 60 * 1000);

        const expiredBargain = await request(testApp)
          .post('/bargain')
          .set('x-api-key', hotelAKey)
          .send({ quote_id });
        expect(expiredBargain.body).toEqual({
          error: 'Quote has expired; please get a new quote',
        });

        const expiredBooking = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({ quote_id, name: 'Late Caller', phone: '9876543211' });
        expect(expiredBooking.body).toEqual({
          error: 'Quote has expired; please get a new quote',
        });
      } finally {
        clockNow = fixedNow;
      }
    });
  });

  describe('Bookings: persistence, duplicate privacy, hold expiry, concurrency, and DB handoffs', () => {
    it('creates a booking request without disk files, returns ref only on same-phone quote retry, and creates private handoff on duplicate stay', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-01-10', nights: 2, guests: 2, rooms: 1 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      const book1 = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id, name: 'Kavita Rao', phone: '+91 98111 22334' });
      expect(book1.status).toBe(200);
      expect(book1.body).toMatchObject({
        saved: true,
        status: 'REQUESTED',
        room: 'deluxe',
        check_in_date: '2027-01-10',
        check_out_date: '2027-01-12',
        rate_per_night: 2800,
        total_amount: 5600,
        booking_hold_minutes: 15,
      });
      const bookingRef = (book1.body as { booking_ref: string }).booking_ref;
      expect(bookingRef).toMatch(/^\d{6}$/);
      expect((book1.body as { say: string }).say).toContain('NOT confirmed');
      expect((book1.body as { say: string }).say.toLowerCase()).not.toMatch(/(?<!not )confirmed/);

      // Ensure no requests.jsonl file was created on disk.
      expect(fs.existsSync(path.resolve(process.cwd(), 'requests.jsonl'))).toBe(false);
      expect(fs.existsSync(path.resolve(process.cwd(), '../../requests.jsonl'))).toBe(false);

      // Post-booking bargain on the used quote must fail.
      const bargainAfterBook = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelAKey)
        .send({ quote_id });
      expect(bargainAfterBook.body).toEqual({
        error: 'Quote has already been used for a booking request',
      });

      // Duplicate #1a: retrying the same quote_id with the SAME phone may return its own booking_ref.
      const samePhoneRetry = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id, name: 'Kavita Rao', phone: '9811122334' });
      expect(samePhoneRetry.body).toMatchObject({
        duplicate: true,
        saved: false,
        booking_ref: bookingRef,
      });

      // Duplicate #1b: retrying the same quote_id with a DIFFERENT phone must NOT leak booking_ref.
      const differentPhoneRetry = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id, name: 'Other Person', phone: '9811199999' });
      expect(differentPhoneRetry.body).toMatchObject({
        duplicate: true,
        saved: false,
      });
      expect(differentPhoneRetry.body).not.toHaveProperty('booking_ref');
      expect(JSON.stringify(differentPhoneRetry.body)).not.toContain(bookingRef);

      // Duplicate #2: a different quote for the same phone on overlapping dates must NOT return booking_ref
      // or any existing booking details; it must create a staff handoff and say the team will call back.
      const quote2Res = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-01-11', nights: 1, guests: 2, rooms: 1 });
      const { quote_id: quote2Id } = quote2Res.body as { quote_id: string };

      const duplicateStayBook = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id: quote2Id, name: 'Kavita Rao', phone: '9811122334' });
      expect(duplicateStayBook.status).toBe(200);
      expect(duplicateStayBook.body).toMatchObject({
        duplicate: true,
        saved: false,
        handoff: true,
      });
      expect(duplicateStayBook.body).not.toHaveProperty('booking_ref');
      expect(duplicateStayBook.body).not.toHaveProperty('check_in_date');
      expect(duplicateStayBook.body).not.toHaveProperty('check_out_date');
      expect(duplicateStayBook.body).not.toHaveProperty('room');
      expect(duplicateStayBook.body).not.toHaveProperty('total_amount');
      expect(JSON.stringify(duplicateStayBook.body)).not.toContain(bookingRef);
      expect((duplicateStayBook.body as { say: string }).say).toContain('call you back');
      expect((duplicateStayBook.body as { say: string }).say).toContain('NOT confirmed');

      const dupHandoffId = (duplicateStayBook.body as { handoff_id: string }).handoff_id;
      const dupHandoff = await db.handoff.findUniqueOrThrow({ where: { id: dupHandoffId } });
      expect(dupHandoff.hotelId).toBe(hotelAId);
      expect(dupHandoff.category).toBe('duplicate_booking');
      expect(dupHandoff.callerPhone).toBe('9811122334');

      // Inventory on 2027-01-10 and 2027-01-11 must have bookedRooms === 1 (not 2 or 3).
      const invRows = await db.roomDailyInventory.findMany({
        where: {
          hotelId: hotelAId,
          roomTypeId: hotelADeluxeId,
          date: {
            in: [new Date('2027-01-10T00:00:00.000Z'), new Date('2027-01-11T00:00:00.000Z')],
          },
        },
      });
      expect(invRows).toHaveLength(2);
      for (const row of invRows) {
        expect(row.bookedRooms).toBe(1);
      }
    });

    it('uses per-hotel hold expiry and lazily releases expired holds after server sleep', async () => {
      const { app: testApp, prisma: db } = requireApp();

      try {
        // Hotel B uses 45-minute hold expiry vs Hotel A's 15-minute hold expiry.
        const quoteB = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelBKey)
          .send({ room: 'cottage', date: '2027-02-01', nights: 1, guests: 2, rooms: 1 });
        const bookB = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelBKey)
          .send({
            quote_id: (quoteB.body as { quote_id: string }).quote_id,
            name: 'Hold Config Guest',
            phone: '9844001100',
          });
        expect(bookB.body).toMatchObject({
          saved: true,
          booking_hold_minutes: 45,
          hold_expires_at: new Date(fixedNow.getTime() + 45 * 60_000).toISOString(),
        });

        // Hotel A suite has totalRooms = 2; book all 2 rooms on 2027-02-05 (15-min hold).
        const quoteA = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'suite', date: '2027-02-05', nights: 1, guests: 4, rooms: 2 });
        const bookA = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (quoteA.body as { quote_id: string }).quote_id,
            name: 'Sleep Release Caller',
            phone: '9844002200',
          });
        expect(bookA.body).toMatchObject({
          saved: true,
          booking_hold_minutes: 15,
          hold_expires_at: new Date(fixedNow.getTime() + 15 * 60_000).toISOString(),
        });
        const heldBookingRef = (bookA.body as { booking_ref: string }).booking_ref;

        // Before expiry (+10 min): rooms are still held -> unavailable.
        clockNow = new Date(fixedNow.getTime() + 10 * 60_000);
        const beforeExpiryQuote = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'suite', date: '2027-02-05', nights: 1, guests: 2, rooms: 2 });
        expect(beforeExpiryQuote.body).toMatchObject({ available: false });

        // Simulate server asleep past 15-min hold (+20 min); no background timer ran.
        // Next request lazily releases the hold and makes the rooms available again.
        clockNow = new Date(fixedNow.getTime() + 20 * 60_000);
        const afterExpiryQuote = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'suite', date: '2027-02-05', nights: 1, guests: 2, rooms: 2 });
        expect(afterExpiryQuote.body).toMatchObject({
          available: true,
          rate_per_night: 4500,
        });

        const releasedBooking = await db.booking.findUniqueOrThrow({
          where: { bookingRef: heldBookingRef },
        });
        expect(releasedBooking.status).toBe('EXPIRED');
        expect(releasedBooking.holdReleasedAt).toEqual(clockNow);

        // Expired hold must create a staff handoff so nobody is silently dropped.
        const expiredHandoffs = await db.handoff.findMany({
          where: {
            hotelId: hotelAId,
            bookingId: releasedBooking.id,
            category: 'expired_hold',
          },
        });
        expect(expiredHandoffs).toHaveLength(1);
        expect(expiredHandoffs[0]?.callerPhone).toBe('9844002200');
        expect(expiredHandoffs[0]?.details).toContain(heldBookingRef);

        // Even the original caller can book again after their previous hold expired.
        const rebook = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (afterExpiryQuote.body as { quote_id: string }).quote_id,
            name: 'Sleep Release Caller',
            phone: '9844002200',
          });
        expect(rebook.body).toMatchObject({ saved: true, status: 'REQUESTED' });
      } finally {
        clockNow = fixedNow;
      }
    });

    it('releases expired holds exactly once under concurrent requests without double-decrement or overbooking', async () => {
      const { app: testApp, prisma: db } = requireApp();

      try {
        // Test A: 5 concurrent releaseExpiredBookingHolds calls must release exactly once.
        const testDate = new Date('2027-02-12T00:00:00.000Z');
        await db.roomDailyInventory.create({
          data: {
            hotelId: hotelAId,
            roomTypeId: hotelADeluxeId,
            date: testDate,
            totalRooms: 4,
            bookedRooms: 1, // 1 active unrelated room already booked
            ratePaise: 280000,
            floorRatePaise: 250000,
            stepPaise: 15000,
          },
        });

        const qHold = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-02-12', nights: 1, guests: 4, rooms: 2 });
        const bHold = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (qHold.body as { quote_id: string }).quote_id,
            name: 'Concurrent Expiry Hold',
            phone: '9855001100',
          });
        expect(bHold.body).toMatchObject({ saved: true });
        const holdRef = (bHold.body as { booking_ref: string }).booking_ref;

        // Now bookedRooms = 1 (active) + 2 (hold) = 3.
        const expiryMoment = new Date(fixedNow.getTime() + 16 * 60_000);
        const releaseResults = await Promise.all(
          Array.from({ length: 5 }, () => releaseExpiredBookingHolds(db, hotelAId, expiryMoment)),
        );
        const totalReleased = releaseResults.reduce((sum, r) => sum + r.releasedCount, 0);
        expect(totalReleased).toBe(1);

        const invAfterDirectRelease = await db.roomDailyInventory.findUniqueOrThrow({
          where: { roomTypeId_date: { roomTypeId: hotelADeluxeId, date: testDate } },
        });
        expect(invAfterDirectRelease.bookedRooms).toBe(1);

        const expiredRow = await db.booking.findUniqueOrThrow({ where: { bookingRef: holdRef } });
        expect(expiredRow.status).toBe('EXPIRED');
        expect(expiredRow.holdReleasedAt).toEqual(expiryMoment);

        const concurrentExpiredHandoffs = await db.handoff.findMany({
          where: {
            hotelId: hotelAId,
            bookingId: expiredRow.id,
            category: 'expired_hold',
          },
        });
        expect(concurrentExpiredHandoffs).toHaveLength(1);

        // Test B: Race 2 concurrent /booking calls when 1 expired hold (2 rooms) frees up at expiry.
        const raceDate = new Date('2027-02-18T00:00:00.000Z');
        await db.roomDailyInventory.create({
          data: {
            hotelId: hotelAId,
            roomTypeId: hotelADeluxeId,
            date: raceDate,
            totalRooms: 4,
            bookedRooms: 2, // 2 already booked; 2 free right now
            ratePaise: 280000,
            floorRatePaise: 250000,
            stepPaise: 15000,
          },
        });

        // Two callers get quotes while 2 rooms are still open; a third caller grabs a 15-min hold.
        const [raceQ1, raceQ2, raceHoldQ] = await Promise.all([
          request(testApp)
            .post('/quote')
            .set('x-api-key', hotelAKey)
            .send({ room: 'deluxe', date: '2027-02-18', nights: 1, guests: 4, rooms: 2 }),
          request(testApp)
            .post('/quote')
            .set('x-api-key', hotelAKey)
            .send({ room: 'deluxe', date: '2027-02-18', nights: 1, guests: 4, rooms: 2 }),
          request(testApp)
            .post('/quote')
            .set('x-api-key', hotelAKey)
            .send({ room: 'deluxe', date: '2027-02-18', nights: 1, guests: 4, rooms: 2 }),
        ]);

        const raceHoldBook = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (raceHoldQ.body as { quote_id: string }).quote_id,
            name: 'Temporary Holder',
            phone: '9855002200',
          });
        expect(raceHoldBook.body).toMatchObject({ saved: true });

        // Advance clock past hold expiry (+16 min, still within 30-min quote TTL for raceQ1/raceQ2)
        // and fire both bookings concurrently. Exactly 1 must win the released 2 rooms.
        clockNow = new Date(fixedNow.getTime() + 16 * 60_000);
        const [raceRes1, raceRes2] = await Promise.all([
          request(testApp)
            .post('/booking')
            .set('x-api-key', hotelAKey)
            .send({
              quote_id: (raceQ1.body as { quote_id: string }).quote_id,
              name: 'Race Winner Or Loser 1',
              phone: '9855003301',
            }),
          request(testApp)
            .post('/booking')
            .set('x-api-key', hotelAKey)
            .send({
              quote_id: (raceQ2.body as { quote_id: string }).quote_id,
              name: 'Race Winner Or Loser 2',
              phone: '9855003302',
            }),
        ]);

        expect(raceRes1.status).toBe(200);
        expect(raceRes2.status).toBe(200);

        const raceBodies = [
          raceRes1.body as { saved?: boolean; available?: boolean },
          raceRes2.body as { saved?: boolean; available?: boolean },
        ];
        expect(raceBodies.filter((r) => r.saved === true)).toHaveLength(1);
        expect(raceBodies.filter((r) => r.available === false)).toHaveLength(1);

        const raceInv = await db.roomDailyInventory.findUniqueOrThrow({
          where: { roomTypeId_date: { roomTypeId: hotelADeluxeId, date: raceDate } },
        });
        expect(raceInv.bookedRooms).toBe(4);
        expect(raceInv.bookedRooms).toBeLessThanOrEqual(raceInv.totalRooms);
      } finally {
        clockNow = fixedNow;
      }
    });

    it('prevents overbooking when two callers concurrently book the last remaining room', async () => {
      const { app: testApp, prisma: db } = requireApp();

      // 2027-01-15 has totalRooms=4 and bookedRooms=3 (only 1 room left).
      const [q1, q2] = await Promise.all([
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-01-15', nights: 1, guests: 2, rooms: 1 }),
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-01-15', nights: 1, guests: 2, rooms: 1 }),
      ]);

      const quoteId1 = (q1.body as { quote_id: string }).quote_id;
      const quoteId2 = (q2.body as { quote_id: string }).quote_id;

      const [res1, res2] = await Promise.all([
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({ quote_id: quoteId1, name: 'Caller One', phone: '9822000001' }),
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({ quote_id: quoteId2, name: 'Caller Two', phone: '9822000002' }),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);

      const results = [
        res1.body as { saved?: boolean; available?: boolean },
        res2.body as { saved?: boolean; available?: boolean },
      ];
      const successes = results.filter((r) => r.saved === true);
      const unavailable = results.filter((r) => r.available === false);

      expect(successes).toHaveLength(1);
      expect(unavailable).toHaveLength(1);

      const inv = await db.roomDailyInventory.findUniqueOrThrow({
        where: {
          roomTypeId_date: {
            roomTypeId: hotelADeluxeId,
            date: new Date('2027-01-15T00:00:00.000Z'),
          },
        },
      });
      expect(inv.bookedRooms).toBe(4);
      expect(inv.bookedRooms).toBeLessThanOrEqual(inv.totalRooms);
    });

    it('persists handoffs in Postgres with emergency 112 instructions and priority levels', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const emergencyRes = await request(testApp)
        .post('/handoff')
        .set('x-api-key', hotelAKey)
        .send({
          category: 'emergency',
          details: 'Guest fainted near pool',
          name: 'Vikram',
          phone: '9833001122',
          room_no: '104',
        });
      expect(emergencyRes.status).toBe(200);
      expect(emergencyRes.body).toMatchObject({
        saved: true,
        category: 'emergency',
        priority: 'URGENT',
      });
      expect((emergencyRes.body as { say: string }).say).toContain('112');

      const handoffId = (emergencyRes.body as { handoff_id: string }).handoff_id;
      const saved = await db.handoff.findUniqueOrThrow({ where: { id: handoffId } });
      expect(saved.hotelId).toBe(hotelAId);
      expect(saved.priority).toBe('URGENT');
      expect(saved.roomNumber).toBe('104');

      const badDetails = await request(testApp)
        .post('/handoff')
        .set('x-api-key', hotelAKey)
        .send({ category: 'taxi', details: '   ' });
      expect(badDetails.status).toBe(200);
      expect(badDetails.body).toEqual({ error: 'Need details' });
    });
  });

  describe('Step 5: Verified booking lookup/change/cancel, staff confirm, service requests, FAQs, and Bolna tools', () => {
    it('requires booking_ref + phone, masks non-existence, throttles brute force, and leaves booking unchanged on change/cancel requests', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-03-01', nights: 2, guests: 2, rooms: 1 });
      const bookRes = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({
          quote_id: (quoteRes.body as { quote_id: string }).quote_id,
          name: 'Ananya Verma',
          phone: '9866001122',
        });
      const bookingRef = (bookRes.body as { booking_ref: string }).booking_ref;

      // Wrong phone vs unknown ref must return identical failure payloads (no existence leak).
      const wrongPhone = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: bookingRef, phone: '9866009999' });
      const unknownRef = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: 'BK-DOESNOT1', phone: '9866009998' });
      const crossHotel = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelBKey)
        .send({ booking_ref: bookingRef, phone: '9866001122' });

      expect(wrongPhone.status).toBe(200);
      expect(wrongPhone.body).toEqual(unknownRef.body);
      expect(wrongPhone.body).toEqual(crossHotel.body);
      expect(wrongPhone.body).toMatchObject({ verified: false });

      // Valid ref + phone succeeds.
      const verifiedLookup = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: bookingRef, phone: '+91 98660 01122' });
      expect(verifiedLookup.status).toBe(200);
      expect(verifiedLookup.body).toMatchObject({
        verified: true,
        booking_ref: bookingRef,
        status: 'REQUESTED',
        room: 'deluxe',
        check_in_date: '2027-03-01',
        check_out_date: '2027-03-03',
        nights: 2,
      });
      expect((verifiedLookup.body as { say: string }).say).toContain('NOT confirmed');

      // Change request creates a BOOKING_CHANGE ServiceRequest and does NOT alter Booking row.
      const changeRes = await request(testApp)
        .post('/booking/change')
        .set('x-api-key', hotelAKey)
        .send({
          booking_ref: bookingRef,
          phone: '9866001122',
          details: 'Shift check-in to 2027-03-05 for 3 nights',
          requested_check_in_date: '2027-03-05',
          requested_nights: '3',
        });
      expect(changeRes.status).toBe(200);
      expect(changeRes.body).toMatchObject({
        verified: true,
        saved: true,
        request_type: 'BOOKING_CHANGE',
        booking_ref: bookingRef,
      });
      expect((changeRes.body as { say: string }).say).toContain('NOT confirmed');

      // Cancellation request creates a BOOKING_CANCELLATION ServiceRequest and does NOT cancel Booking row.
      const cancelRes = await request(testApp)
        .post('/booking/cancel')
        .set('x-api-key', hotelAKey)
        .send({
          booking_ref: bookingRef,
          phone: '9866001122',
          reason: 'Travel plans postponed',
        });
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body).toMatchObject({
        verified: true,
        saved: true,
        request_type: 'BOOKING_CANCELLATION',
        booking_ref: bookingRef,
      });
      expect((cancelRes.body as { say: string }).say).toContain('NOT confirmed');

      const bookingRow = await db.booking.findUniqueOrThrow({ where: { bookingRef } });
      expect(bookingRow.status).toBe('REQUESTED');
      expect(formatUtcDateIso(bookingRow.checkInDate)).toBe('2027-03-01');
      expect(bookingRow.nights).toBe(2);

      const serviceReqs = await db.serviceRequest.findMany({
        where: { hotelId: hotelAId, bookingId: bookingRow.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(serviceReqs.map((r) => r.type)).toEqual(['BOOKING_CHANGE', 'BOOKING_CANCELLATION']);

      // Repeated failed verification attempts get throttled after 5 failures (even rotating phone numbers).
      for (let i = 1; i <= 5; i += 1) {
        const fail = await request(testApp)
          .post('/booking/lookup')
          .set('x-api-key', hotelAKey)
          .send({ booking_ref: bookingRef, phone: `980000000${String(i)}` });
        expect(fail.body).toMatchObject({ verified: false });
      }
      const lockedOut = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: bookingRef, phone: '9866001122' });
      expect(lockedOut.body).toMatchObject({ verified: false, rate_limited: true });

      // Per-IP verification route limiter also blocks excessive bursts across random refs.
      const strictApp = createApp({
        prisma: db,
        logger: createLogger(true),
        now: () => clockNow,
        verificationRateLimitMax: 2,
      });
      await request(strictApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: 'BK-BURST001', phone: '9811111111' });
      await request(strictApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: 'BK-BURST002', phone: '9811111112' });
      const throttledBurst = await request(strictApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: 'BK-BURST003', phone: '9811111113' });
      expect(throttledBurst.body as { verified: boolean; rate_limited?: boolean }).toMatchObject({
        verified: false,
        rate_limited: true,
      });
    });

    it('generates unique 6-digit booking refs (retrying DB collisions) and matches spaces, hyphens, lowercase, and missing BK prefix while enforcing phone verification and lockouts', async () => {
      const { app: testApp, prisma: db } = requireApp();

      expect(getBookingRefLookupVariants('bk e186-e54a').rateLimitKey).toBe('E186E54A');
      expect(getBookingRefLookupVariants('E186E54A').exactCandidates).toContain('BK-E186E54A');
      expect(getBookingRefLookupVariants('4 8 2-9 1 3').rateLimitKey).toBe('482913');

      // 1. Seed a legacy BK-XXXXXXXX booking and verify spaces, hyphens, lowercase, and missing BK prefix.
      const legacyGuest = await db.guest.upsert({
        where: { hotelId_phone: { hotelId: hotelAId, phone: '9866778899' } },
        update: { name: 'Legacy Voice Guest' },
        create: { hotelId: hotelAId, name: 'Legacy Voice Guest', phone: '9866778899' },
      });
      const legacyCode = `E${runSuffix.slice(0, 7).toUpperCase()}`;
      const legacyRef = `BK-${legacyCode}`;
      await db.booking.create({
        data: {
          hotelId: hotelAId,
          guestId: legacyGuest.id,
          roomTypeId: hotelADeluxeId,
          bookingRef: legacyRef,
          checkInDate: new Date('2027-04-01T00:00:00.000Z'),
          checkOutDate: new Date('2027-04-03T00:00:00.000Z'),
          nights: 2,
          guestsCount: 2,
          roomsCount: 1,
          ratePerNightPaise: 280000,
          totalBeforeTaxPaise: 560000,
          taxPaise: 0,
          totalAmountPaise: 560000,
          status: 'REQUESTED',
        },
      });

      const legacyLower = legacyCode.toLowerCase();
      const legacySplit = `${legacyLower.slice(0, 4)} ${legacyLower.slice(4)}`;

      const legacyWrongPhone = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: legacySplit, phone: '9800998877' });
      expect(legacyWrongPhone.body).toMatchObject({ verified: false });

      const legacySpacesLookup = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: `bk ${legacySplit}`, phone: '9866778899' });
      expect(legacySpacesLookup.body).toMatchObject({
        verified: true,
        booking_ref: legacyRef,
        status: 'REQUESTED',
      });

      const legacyNoBkChange = await request(testApp)
        .post('/booking/change')
        .set('x-api-key', hotelAKey)
        .send({
          booking_ref: `${legacyLower.slice(0, 4)}-${legacyLower.slice(4)}`,
          phone: '9866778899',
          details: 'Prefer late checkout if available',
        });
      expect(legacyNoBkChange.body).toMatchObject({
        verified: true,
        saved: true,
        request_type: 'BOOKING_CHANGE',
        booking_ref: legacyRef,
      });

      const legacyNoBkCancel = await request(testApp)
        .post('/booking/cancel')
        .set('x-api-key', hotelAKey)
        .send({
          booking_ref: legacyLower,
          phone: '9866778899',
          reason: 'Trip rescheduled',
        });
      expect(legacyNoBkCancel.body).toMatchObject({
        verified: true,
        saved: true,
        request_type: 'BOOKING_CANCELLATION',
        booking_ref: legacyRef,
      });

      // 2. New 6-digit booking lookup with spaces/hyphens and accidental BK prefix, plus collision retry.
      const q1 = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-04-05', nights: 1, guests: 2, rooms: 1 });
      const b1 = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({
          quote_id: (q1.body as { quote_id: string }).quote_id,
          name: 'Six Digit Guest',
          phone: '9866881122',
        });
      const sixDigitRef = (b1.body as { booking_ref: string }).booking_ref;
      expect(sixDigitRef).toMatch(/^\d{6}$/);

      const spacedSixDigit = `${sixDigitRef.slice(0, 3)} ${sixDigitRef.slice(3)}`;
      const spacedLookup = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: spacedSixDigit, phone: '9866881122' });
      expect(spacedLookup.body).toMatchObject({
        verified: true,
        booking_ref: sixDigitRef,
      });

      const prefixedLookup = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: `bk-${sixDigitRef}`, phone: '9866881122' });
      expect(prefixedLookup.body).toMatchObject({
        verified: true,
        booking_ref: sixDigitRef,
      });

      // Collision retry test: first candidate returns existing sixDigitRef, second returns unique 6 digits.
      const q2 = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-04-08', nights: 1, guests: 1, rooms: 1 });
      const hotelARecord = await db.hotel.findUniqueOrThrow({ where: { id: hotelAId } });
      let candidateIdx = 0;
      const freshFallbackRef = String(crypto.randomInt(100_000, 1_000_000));
      const collisionCandidates = [
        sixDigitRef,
        freshFallbackRef === sixDigitRef ? '774422' : freshFallbackRef,
      ];
      const customBookingsService = createBookingsService(db, {
        now: () => clockNow,
        generateBookingRef: () => {
          const val = collisionCandidates[candidateIdx] ?? '774499';
          candidateIdx += 1;
          return val;
        },
      });
      const b2 = await customBookingsService.createBooking(hotelARecord, {
        quote_id: (q2.body as { quote_id: string }).quote_id,
        name: 'Collision Retry Guest',
        phone: '9866883344',
      });
      expect(b2).toMatchObject({
        saved: true,
        booking_ref: collisionCandidates[1],
      });
      expect(candidateIdx).toBe(2);

      // 3. Brute-force lockout cannot be bypassed by varying spacing/casing/missing BK prefix.
      const bruteVariants = [
        `bk-${legacyLower}`,
        legacyLower,
        `bk ${legacySplit}`,
        `${legacyLower.slice(0, 2)} ${legacyLower.slice(2, 4)}-${legacyLower.slice(4)}`,
        `BK${legacyCode}`,
      ];
      for (let i = 0; i < bruteVariants.length; i += 1) {
        const res = await request(testApp)
          .post('/booking/lookup')
          .set('x-api-key', hotelAKey)
          .send({ booking_ref: bruteVariants[i], phone: `989900000${String(i)}` });
        expect(res.body).toMatchObject({ verified: false });
      }
      const lockedLegacy = await request(testApp)
        .post('/booking/lookup')
        .set('x-api-key', hotelAKey)
        .send({ booking_ref: legacySplit, phone: '9866778899' });
      expect(lockedLegacy.body).toMatchObject({ verified: false, rate_limited: true });
    });

    it('supports staff-only booking confirmation that stops hold expiry and cannot be called by the voice agent', async () => {
      const { app: testApp, prisma: db } = requireApp();
      const staffBookingsService = createBookingsService(db, { now: () => clockNow });

      try {
        const quoteRes = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-03-10', nights: 1, guests: 2, rooms: 2 });
        const bookRes = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (quoteRes.body as { quote_id: string }).quote_id,
            name: 'Staff Confirmed Guest',
            phone: '9877001122',
          });
        const bookingRef = (bookRes.body as { booking_ref: string }).booking_ref;

        // No HTTP confirm route exists for the voice agent.
        const voiceConfirmAttempt = await request(testApp)
          .post('/booking/confirm')
          .set('x-api-key', hotelAKey)
          .send({ booking_ref: bookingRef });
        expect(voiceConfirmAttempt.status).toBe(404);

        const confirmRes = await staffBookingsService.confirmBookingByStaff(
          hotelAId,
          bookingRef,
          'manager@sunriseresort',
        );
        expect(confirmRes).toMatchObject({
          confirmed: true,
          booking_ref: bookingRef,
          status: 'CONFIRMED',
        });

        const updatedRow = await db.booking.findUniqueOrThrow({ where: { bookingRef } });
        expect(updatedRow.status).toBe('CONFIRMED');
        expect(updatedRow.holdExpiresAt).toBeNull();
        expect(updatedRow.confirmedBy).toBe('manager@sunriseresort');

        // Advance clock well past the 15-min hold expiry: rooms stay held and no expired_hold handoff is created.
        clockNow = new Date(fixedNow.getTime() + 60 * 60_000);
        const releaseCheck = await releaseExpiredBookingHolds(db, hotelAId, clockNow);
        expect(releaseCheck.releasedBookingIds).not.toContain(updatedRow.id);

        const afterSleepLookup = await request(testApp)
          .post('/booking/lookup')
          .set('x-api-key', hotelAKey)
          .send({ booking_ref: bookingRef, phone: '9877001122' });
        expect(afterSleepLookup.body).toMatchObject({
          verified: true,
          booking_ref: bookingRef,
          status: 'STAFF_APPROVED',
        });
        expect(JSON.stringify(afterSleepLookup.body).toLowerCase()).not.toContain('confirmed');

        // Also ensure an expired booking cannot be confirmed after its hold has already expired.
        const quoteExpired = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-03-12', nights: 1, guests: 1, rooms: 1 });
        const bookExpired = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (quoteExpired.body as { quote_id: string }).quote_id,
            name: 'Too Late Guest',
            phone: '9877009988',
          });
        const expiredRef = (bookExpired.body as { booking_ref: string }).booking_ref;
        clockNow = new Date(clockNow.getTime() + 20 * 60_000);

        const lateStaffConfirm = await staffBookingsService.confirmBookingByStaff(
          hotelAId,
          expiredRef,
          'manager@sunriseresort',
        );
        expect(lateStaffConfirm).toEqual({
          confirmed: false,
          error: 'Cannot confirm a cancelled or expired booking',
        });
      } finally {
        clockNow = fixedNow;
      }
    });

    it('logs housekeeping, wake-up call, restaurant reservation, taxi, and high-priority complaint requests', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const housekeeping = await request(testApp)
        .post('/requests/housekeeping')
        .set('x-api-key', hotelAKey)
        .send({ details: 'Need 2 extra bath towels', room_no: '205', phone: '' });
      expect(housekeeping.status).toBe(200);
      expect(housekeeping.body).toMatchObject({
        saved: true,
        request_type: 'HOUSEKEEPING',
        priority: 'NORMAL',
      });

      const wakeup = await request(testApp)
        .post('/requests/wakeup')
        .set('x-api-key', hotelAKey)
        .send({ wake_time: '06:00 AM', date: '2026-12-26', room_no: '205', phone: '' });
      expect(wakeup.status).toBe(200);
      expect(wakeup.body).toMatchObject({
        saved: true,
        request_type: 'WAKE_UP_CALL',
        priority: 'NORMAL',
      });

      const restaurant = await request(testApp)
        .post('/requests/restaurant')
        .set('x-api-key', hotelAKey)
        .send({
          date: '2026-12-26',
          reservation_time: '08:30 PM',
          party_size: '4',
          name: 'Neha Singh',
          phone: '9888001122',
          room_no: '',
          details: 'Window table if possible',
        });
      expect(restaurant.status).toBe(200);
      expect(restaurant.body).toMatchObject({
        saved: true,
        request_type: 'RESTAURANT_RESERVATION',
        priority: 'NORMAL',
      });

      const taxi = await request(testApp).post('/requests/taxi').set('x-api-key', hotelAKey).send({
        pickup_time: '07:00 AM',
        destination: 'Udaipur Airport',
        date: '',
        passengers: '',
        name: 'Neha Singh',
        phone: '9888001122',
      });
      expect(taxi.status).toBe(200);
      expect(taxi.body).toMatchObject({
        saved: true,
        request_type: 'TAXI',
        priority: 'NORMAL',
      });

      const complaint = await request(testApp)
        .post('/requests/complaint')
        .set('x-api-key', hotelAKey)
        .send({
          details: 'AC is making loud rattling noise',
          category: 'ac',
          room_no: '205',
          phone: '9888001122',
        });
      expect(complaint.status).toBe(200);
      expect(complaint.body).toMatchObject({
        saved: true,
        request_type: 'COMPLAINT',
        priority: 'HIGH',
      });

      const createdIds = [
        (housekeeping.body as { request_id: string }).request_id,
        (wakeup.body as { request_id: string }).request_id,
        (restaurant.body as { request_id: string }).request_id,
        (taxi.body as { request_id: string }).request_id,
        (complaint.body as { request_id: string }).request_id,
      ];
      const rows = await db.serviceRequest.findMany({
        where: { id: { in: createdIds }, hotelId: hotelAId },
      });
      expect(rows).toHaveLength(5);

      for (const body of [
        housekeeping.body,
        wakeup.body,
        restaurant.body,
        taxi.body,
        complaint.body,
      ]) {
        const say = (body as { say: string }).say.toLowerCase();
        expect(say).not.toMatch(/(?<!not )confirmed/);
      }

      const badTaxiDate = await request(testApp)
        .post('/requests/taxi')
        .set('x-api-key', hotelAKey)
        .send({
          pickup_time: '07:00 AM',
          destination: 'Airport',
          date: '2026-02-31',
          name: 'Neha Singh',
          phone: '9888001122',
        });
      expect(badTaxiDate.body).toEqual({ error: 'Invalid calendar date; use YYYY-MM-DD' });
    });

    it('answers per-hotel FAQs from Postgres and hands off missing, health, and emergency questions', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const faqA = await request(testApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'What time is breakfast?' });
      expect(faqA.body).toMatchObject({
        found: true,
        topic: 'breakfast',
        answer: 'Breakfast at Hotel A is 8:00 AM to 10:30 AM.',
      });

      const faqB = await request(testApp)
        .post('/faq')
        .set('x-api-key', hotelBKey)
        .send({ question: 'What time is breakfast?' });
      expect(faqB.body).toMatchObject({
        found: true,
        topic: 'breakfast',
        answer: 'Breakfast at Hotel B is 7:30 AM to 10:00 AM.',
      });

      const checkInFaq = await request(testApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'What is your check-in and check-out time?' });
      expect(checkInFaq.body).toMatchObject({
        found: true,
        topic: 'check_in_out',
      });
      expect((checkInFaq.body as { answer: string }).answer).toContain('14:00');

      // Hotel B does not have a pool FAQ -> must hand off instead of inventing an answer.
      const missingFaq = await request(testApp).post('/faq').set('x-api-key', hotelBKey).send({
        question: 'Do you have a swimming pool?',
        name: 'Curious Guest',
        phone: '9899001122',
      });
      expect(missingFaq.body).toMatchObject({
        found: false,
        handoff: true,
        saved: true,
      });
      const missingHandoff = await db.handoff.findUniqueOrThrow({
        where: { id: (missingFaq.body as { handoff_id: string }).handoff_id },
      });
      expect(missingHandoff.hotelId).toBe(hotelBId);
      expect(missingHandoff.category).toBe('faq_missing');

      const healthFaq = await request(testApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'I have a fever, what medicine should I take?' });
      expect(healthFaq.body).toMatchObject({
        found: false,
        handoff: true,
        health_handoff: true,
      });
      const healthHandoff = await db.handoff.findUniqueOrThrow({
        where: { id: (healthFaq.body as { handoff_id: string }).handoff_id },
      });
      expect(healthHandoff.category).toBe('health');
      expect(healthHandoff.priority).toBe('HIGH');

      const emergencyFaq = await request(testApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'Someone has chest pain and needs an ambulance' });
      expect(emergencyFaq.body).toMatchObject({
        found: false,
        handoff: true,
        emergency: true,
      });
      expect((emergencyFaq.body as { say: string }).say).toContain('112');
    });

    it('ships valid Bolna custom_task JSON tools and updated IST/relative-date prompt without confirm tool', () => {
      const repoRoot = path.resolve(__dirname, '../../..');
      const toolsDir = path.join(repoRoot, 'agent', 'tools');
      const toolFiles = fs
        .readdirSync(toolsDir)
        .filter((f) => f.endsWith('.json'))
        .sort();

      expect(toolFiles).toEqual([
        'bargain.json',
        'booking.json',
        'booking_cancel.json',
        'booking_change.json',
        'booking_lookup.json',
        'complaint.json',
        'handoff.json',
        'hotel_faq.json',
        'housekeeping.json',
        'quote.json',
        'restaurant_reservation.json',
        'taxi_request.json',
        'wakeup_call.json',
      ]);

      for (const file of toolFiles) {
        const raw = fs.readFileSync(path.join(toolsDir, file), 'utf8');
        const def = JSON.parse(raw) as {
          name: string;
          description: string;
          pre_call_message: string;
          parameters: { properties: Record<string, unknown>; required: string[] };
          key: string;
          value: {
            method: string;
            url: string;
            headers: Record<string, string>;
            param: Record<string, string>;
          };
        };

        expect(def.key).toBe('custom_task');
        expect(def.value.method).toBe('POST');
        expect(def.value.url).not.toContain('confirm');
        expect(def.value.headers['x-api-key']).toBe('<HOTEL_API_KEY>');
        for (const propName of Object.keys(def.parameters.properties)) {
          expect(def.value.param[propName]).toBe(`%(${propName})s`);
        }

        const rendered = JSON.parse(
          renderBolnaToolDefinition(raw, 'https://example.onrender.com/', 'hotel-test-key'),
        ) as typeof def;
        expect(rendered.value.url).toMatch(/^https:\/\/example\.onrender\.com\//);
        expect(rendered.value.url).not.toContain('<YOUR_API_BASE_URL>');
        expect(rendered.value.headers['x-api-key']).toBe('hotel-test-key');
      }

      const prompt = fs.readFileSync(path.join(repoRoot, 'agent', 'prompt.md'), 'utf8');
      expect(prompt).toContain('{{current_date}}');
      expect(prompt).toContain('{{current_time}}');
      expect(prompt).toContain('{{timezone}}');
      expect(prompt).not.toMatch(/(?<!\{)\{(current_date|current_time|timezone)\}(?!\})/);
      expect(prompt).toContain('The greeting has already been spoken. Do not repeat it.');
      expect(prompt).toContain('BOOKING RULES');
      expect(prompt).toContain('Aapki request save nahi ho payi hai.');
      expect(prompt).toContain('digit by digit');
      expect(prompt).toContain('read back');
      expect(prompt).toContain('one digit at a time');
      expect(prompt).toContain('Asia/Kolkata');
      expect(prompt).toContain('"kal"');
      expect(prompt).toContain('room type');
      expect(prompt).toContain('hotel_faq');
      expect(prompt).toContain('112');
    });

    it('normalizes Bolna %(param)s placeholders, "None", null, and stringified numbers on optional fields', async () => {
      const { app: testApp, alertsService: alerts } = requireApp();

      const faqRes = await request(testApp).post('/faq').set('x-api-key', hotelAKey).send({
        question: 'What are breakfast timings?',
        name: '%(name)s',
        phone: null,
      });
      expect(faqRes.status).toBe(200);
      expect((faqRes.body as { found: boolean }).found).toBe(true);

      const quoteRes = await request(testApp).post('/quote').set('x-api-key', hotelAKey).send({
        room: 'deluxe',
        date: '2026-12-27',
        nights: '2',
        guests: '2',
        rooms: '1',
        name: 'None',
        phone: '%(phone)s',
      });
      expect(quoteRes.status).toBe(200);
      expect((quoteRes.body as { quote_id?: string }).quote_id).toBeTruthy();

      const hkRes = await request(testApp)
        .post('/requests/housekeeping')
        .set('x-api-key', hotelAKey)
        .send({
          details: 'Need extra water bottles',
          room_no: '205',
          name: '%(name)s',
          phone: '%(phone)s',
        });
      expect(hkRes.status).toBe(200);
      expect((hkRes.body as { saved?: boolean }).saved).toBe(true);

      const taxiRes = await request(testApp)
        .post('/requests/taxi')
        .set('x-api-key', hotelAKey)
        .send({
          pickup_time: '07:30 AM',
          destination: 'Airport',
          date: '%(date)s',
          pickup_location: 'None',
          passengers: null,
          name: 'Riya',
          phone: '9822223333',
          room_no: '%(room_no)s',
          details: '',
        });
      expect(taxiRes.status).toBe(200);
      expect((taxiRes.body as { saved?: boolean }).saved).toBe(true);

      const changeValidationRes = await request(testApp)
        .post('/booking/change')
        .set('x-api-key', hotelAKey)
        .send({
          booking_ref: 'BK-NOPE999',
          phone: '9822223333',
          details: 'Move check-in date',
          requested_check_in_date: '%(requested_check_in_date)s',
          requested_nights: null,
          requested_rooms: 'None',
        });
      expect(changeValidationRes.status).toBe(200);
      expect(changeValidationRes.body).toMatchObject({ verified: false });

      await alerts.waitForIdle();
    });
  });

  describe('Step 6: Staff email alerts (Resend HTTP API), retry/backoff, concurrency, isolation, and maintenance', () => {
    it('saves StaffAlert in the same transaction, marks priority subjects, minimizes PII, and never fails/delays caller requests', async () => {
      const { app: testApp, prisma: db, alertsService: alerts } = requireApp();
      await alerts.waitForIdle();
      capturedEmails = [];

      // Hold email delivery behind an explicit gate so we prove deterministically
      // that the caller's HTTP response never waits for Resend.
      let releaseEmailSend: (() => void) | undefined;
      let emailFinished = false;
      const emailGate = new Promise<void>((resolve) => {
        releaseEmailSend = resolve;
      });
      emailBehavior = async () => {
        await emailGate;
        emailFinished = true;
        return { ok: false, retryable: true, error: '500 simulated resend outage' };
      };

      try {
        const handoffRes = await request(testApp)
          .post('/handoff')
          .set('x-api-key', hotelAKey)
          .send({
            category: 'emergency',
            details: 'Guest fainted in room 302, call +91 98123 45678',
            name: 'Priya Nair',
            phone: '9812345678',
            room_no: '302',
          });

        expect(handoffRes.status).toBe(200);
        expect(handoffRes.body).toMatchObject({ saved: true, priority: 'URGENT' });
        // HTTP response returned BEFORE the email gate was even released.
        expect(emailFinished).toBe(false);

        const handoffId = (handoffRes.body as { handoff_id: string }).handoff_id;
        // StaffAlert row is already saved in DB immediately when HTTP returns.
        const immediateAlert = await db.staffAlert.findUniqueOrThrow({
          where: { handoffId },
        });
        expect(immediateAlert.hotelId).toBe(hotelAId);
        expect(immediateAlert.subject).toMatch(/^\[URGENT\] /);
        expect(immediateAlert.recipientEmail).toBe(`desk-a-${runSuffix}@sunrisetest.invalid`);
        expect(immediateAlert.bodyText).toContain('******5678');
        expect(immediateAlert.bodyText).not.toContain('9812345678');
        expect(immediateAlert.bodyText).not.toContain('98123 45678');
        expect(immediateAlert.bodyText).not.toContain('Priya Nair');

        releaseEmailSend?.();
        await alerts.waitForIdle();
        expect(emailFinished).toBe(true);
        const failedAlert = await db.staffAlert.findUniqueOrThrow({
          where: { id: immediateAlert.id },
        });
        expect(failedAlert.status).toBe('FAILED');
        expect(failedAlert.attempts).toBe(1);
        expect(failedAlert.nextAttemptAt.getTime()).toBeGreaterThan(clockNow.getTime());

        // Verify service requests also save StaffAlerts with [HIGH PRIORITY] for complaints and isolate by hotel.
        emailBehavior = () =>
          Promise.resolve({
            ok: true,
            messageId: `ok-${crypto.randomUUID().slice(0, 6)}`,
          });

        const complaintRes = await request(testApp)
          .post('/requests/complaint')
          .set('x-api-key', hotelBKey)
          .send({
            details: 'Water heater not working',
            room_no: '12',
            phone: '9822334455',
          });
        expect(complaintRes.status).toBe(200);
        const complaintId = (complaintRes.body as { request_id: string }).request_id;
        const complaintAlert = await db.staffAlert.findUniqueOrThrow({
          where: { serviceRequestId: complaintId },
        });
        expect(complaintAlert.hotelId).toBe(hotelBId);
        expect(complaintAlert.subject).toMatch(/^\[HIGH PRIORITY\] /);
        expect(complaintAlert.recipientEmail).toBe(`desk-b-${runSuffix}@pinetest.invalid`);

        await alerts.waitForIdle();
        const sentComplaintAlert = await db.staffAlert.findUniqueOrThrow({
          where: { id: complaintAlert.id },
        });
        expect(sentComplaintAlert.status).toBe('SENT');
        expect(capturedEmails.some((e) => e.to === `desk-b-${runSuffix}@pinetest.invalid`)).toBe(
          true,
        );
        expect(
          capturedEmails.some(
            (e) =>
              e.to === `desk-a-${runSuffix}@sunrisetest.invalid` && e.subject.includes('Complaint'),
          ),
        ).toBe(false);
      } finally {
        releaseEmailSend?.();
        emailBehavior = () =>
          Promise.resolve({
            ok: true,
            messageId: `mock-${crypto.randomUUID().slice(0, 8)}`,
          });
        await alerts.waitForIdle();
        clockNow = fixedNow;
      }
    });

    it('retries failed alerts with exponential backoff up to maxAttempts and prevents duplicate emails under concurrent processes', async () => {
      const { prisma: db, alertsService: alerts } = requireApp();
      await alerts.waitForIdle();

      const retryStart = new Date('2027-04-01T10:00:00.000Z');
      clockNow = retryStart;
      capturedEmails = [];

      // Create an isolated hotel for retry/backoff testing (with alertEmail configured).
      const isolatedKey = `retry-hotel-${runSuffix}`;
      const [retryHotel, noEmailHotel] = await Promise.all([
        db.hotel.create({
          data: {
            slug: `retry-hotel-${runSuffix}`,
            name: 'Retry Isolation Hotel',
            city: 'Jaipur',
            checkInTime: '14:00',
            checkOutTime: '11:00',
            alertEmail: `retry-${runSuffix}@hoteltest.invalid`,
            apiKeyHash: hashApiKey(isolatedKey),
          },
        }),
        db.hotel.create({
          data: {
            slug: `no-email-${runSuffix}`,
            name: 'No Email Hotel',
            city: 'Goa',
            checkInTime: '14:00',
            checkOutTime: '11:00',
            alertEmail: null,
            apiKeyHash: hashApiKey(`no-email-${runSuffix}`),
          },
        }),
      ]);

      try {
        // Test A: Permanent failure exhausts maxAttempts = 5 with exponential backoff (1m, 4m, 16m, 60m).
        const [handoff, noEmailHandoff, concHandoff] = await Promise.all([
          db.handoff.create({
            data: {
              hotelId: retryHotel.id,
              category: 'taxi',
              priority: 'NORMAL',
              status: 'OPEN',
              details: 'Need cab to station',
            },
          }),
          db.handoff.create({
            data: {
              hotelId: noEmailHotel.id,
              category: 'other',
              priority: 'NORMAL',
              status: 'OPEN',
              details: 'No email test',
            },
          }),
          db.handoff.create({
            data: {
              hotelId: retryHotel.id,
              category: 'complaint',
              priority: 'HIGH',
              status: 'OPEN',
              details: 'Concurrency dedup test',
            },
          }),
        ]);

        const alert = await db.staffAlert.create({
          data: {
            hotelId: retryHotel.id,
            handoffId: handoff.id,
            recipientEmail: retryHotel.alertEmail,
            priority: 'NORMAL',
            status: 'PENDING',
            subject: '[Action Needed] Retry Isolation Hotel - Taxi',
            bodyText: 'Summary: Need cab to station',
            maxAttempts: 5,
            nextAttemptAt: retryStart,
          },
        });

        emailBehavior = () =>
          Promise.resolve({ ok: false, retryable: true, error: '503 temporary error' });

        // Attempt 1 (t=0m -> nextAttemptAt at t+1m).
        const r1 = await alerts.processPendingAlerts({ now: retryStart, hotelId: retryHotel.id });
        expect(r1.failed).toBe(1);

        // Before backoff window (+30s): not due yet.
        const tooEarly = await alerts.processPendingAlerts({
          now: new Date(retryStart.getTime() + 30_000),
          hotelId: retryHotel.id,
        });
        expect(tooEarly.claimed).toBe(0);

        // Attempt 2 (+1m -> next +4m = +5m), Attempt 3 (+5m -> next +16m = +21m),
        // Attempt 4 (+21m -> next +60m = +81m), Attempt 5 (+81m -> exhausted).
        await alerts.processPendingAlerts({
          now: new Date(retryStart.getTime() + 60_000),
          hotelId: retryHotel.id,
        });
        await alerts.processPendingAlerts({
          now: new Date(retryStart.getTime() + 5 * 60_000),
          hotelId: retryHotel.id,
        });
        await alerts.processPendingAlerts({
          now: new Date(retryStart.getTime() + 21 * 60_000),
          hotelId: retryHotel.id,
        });
        await alerts.processPendingAlerts({
          now: new Date(retryStart.getTime() + 81 * 60_000),
          hotelId: retryHotel.id,
        });

        const exhaustedAlert = await db.staffAlert.findUniqueOrThrow({ where: { id: alert.id } });
        expect(exhaustedAlert.attempts).toBe(5);
        expect(exhaustedAlert.status).toBe('FAILED');

        // Attempt 6 well in the future must NOT run because maxAttempts=5 was reached.
        const afterLimit = await alerts.processPendingAlerts({
          now: new Date(retryStart.getTime() + 10 * 60 * 60_000),
          hotelId: retryHotel.id,
        });
        expect(afterLimit.claimed).toBe(0);

        // Missing alertEmail hotel creates SKIPPED alert and does not fail.
        const noEmailAlert = await db.staffAlert.create({
          data: {
            hotelId: noEmailHotel.id,
            handoffId: noEmailHandoff.id,
            recipientEmail: null,
            priority: 'NORMAL',
            status: 'PENDING',
            subject: '[Action Needed] No Email Hotel - Other',
            bodyText: 'Summary: No email test',
            nextAttemptAt: retryStart,
          },
        });
        const skipSummary = await alerts.processPendingAlerts({
          now: retryStart,
          hotelId: noEmailHotel.id,
        });
        expect(skipSummary.skipped).toBe(1);
        const skippedRow = await db.staffAlert.findUniqueOrThrow({
          where: { id: noEmailAlert.id },
        });
        expect(skippedRow.status).toBe('SKIPPED');

        // Test B: Two concurrent worker processes running at the exact same time must send ONLY ONE email.
        capturedEmails = [];
        let deliverCount = 0;
        const slowConcurrentSender: EmailSender = {
          async sendEmail(payload) {
            deliverCount += 1;
            capturedEmails.push(payload);
            await new Promise((resolve) => setTimeout(resolve, 150));
            return { ok: true, messageId: `msg-${String(deliverCount)}` };
          },
        };

        const workerA = createAlertsService(db, slowConcurrentSender, {
          logger: createLogger(true),
          now: () => retryStart,
        });
        const workerB = createAlertsService(db, slowConcurrentSender, {
          logger: createLogger(true),
          now: () => retryStart,
        });

        const concAlert = await db.staffAlert.create({
          data: {
            hotelId: retryHotel.id,
            handoffId: concHandoff.id,
            recipientEmail: retryHotel.alertEmail,
            priority: 'HIGH',
            status: 'PENDING',
            subject: `[HIGH PRIORITY] Retry Isolation Hotel - Complaint (${runSuffix})`,
            bodyText: 'Summary: Concurrency dedup test',
            nextAttemptAt: retryStart,
          },
        });

        const [sumA, sumB] = await Promise.all([
          workerA.processPendingAlerts({ now: retryStart, hotelId: retryHotel.id }),
          workerB.processPendingAlerts({ now: retryStart, hotelId: retryHotel.id }),
        ]);

        const matchingEmails = capturedEmails.filter(
          (e) => e.idempotencyKey === `staff-alert-${concAlert.id}`,
        );
        expect(matchingEmails).toHaveLength(1);
        expect(sumA.sent + sumB.sent).toBe(1);

        const finalConcAlert = await db.staffAlert.findUniqueOrThrow({
          where: { id: concAlert.id },
        });
        expect(finalConcAlert.status).toBe('SENT');
        expect(finalConcAlert.attempts).toBe(1);
      } finally {
        emailBehavior = () =>
          Promise.resolve({
            ok: true,
            messageId: `mock-${crypto.randomUUID().slice(0, 8)}`,
          });
        clockNow = fixedNow;
        await db.hotel.deleteMany({ where: { id: { in: [retryHotel.id, noEmailHotel.id] } } });
      }
    });

    it('protects POST /internal/maintenance and runs expired-hold release plus alert delivery', async () => {
      const { app: testApp, prisma: db, alertsService: alerts } = requireApp();
      await alerts.waitForIdle();
      capturedEmails = [];

      // Unconfigured secret returns 503.
      const unconfiguredApp = createApp({
        prisma: db,
        logger: createLogger(true),
        now: () => clockNow,
        emailSender: mockEmailSender,
      });
      const res503 = await request(unconfiguredApp).post('/internal/maintenance').send({});
      expect(res503.status).toBe(503);

      // Missing secret, wrong secret, or hotel x-api-key must return 401.
      const missingAuth = await request(testApp).post('/internal/maintenance').send({});
      expect(missingAuth.status).toBe(401);

      const hotelKeyAuth = await request(testApp)
        .post('/internal/maintenance')
        .set('x-api-key', hotelAKey)
        .send({});
      expect(hotelKeyAuth.status).toBe(401);

      const wrongSecret = await request(testApp)
        .post('/internal/maintenance')
        .set('x-maintenance-secret', 'wrong-secret')
        .send({});
      expect(wrongSecret.status).toBe(401);

      try {
        // Create a booking hold on Hotel A (15 min) that will expire while server is "asleep".
        const qRes = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-04-10', nights: 1, guests: 2, rooms: 1 });
        const bRes = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (qRes.body as { quote_id: string }).quote_id,
            name: 'Cron Hold Guest',
            phone: '9866112233',
          });
        const heldRef = (bRes.body as { booking_ref: string }).booking_ref;

        // Advance clock past hold expiry and call protected maintenance endpoint.
        clockNow = new Date(fixedNow.getTime() + 25 * 60_000);
        const maintRes = await request(testApp)
          .post('/internal/maintenance')
          .set('x-maintenance-secret', maintenanceSecret)
          .send({});

        expect(maintRes.status).toBe(200);
        expect(maintRes.body).toMatchObject({
          ok: true,
          holds_released: 1,
        });
        expect((maintRes.body as { hotels_checked: number }).hotels_checked).toBeGreaterThanOrEqual(
          2,
        );
        expect((maintRes.body as { alerts: { sent: number } }).alerts.sent).toBeGreaterThanOrEqual(
          1,
        );

        const expiredBooking = await db.booking.findUniqueOrThrow({
          where: { bookingRef: heldRef },
        });
        expect(expiredBooking.status).toBe('EXPIRED');

        const expiredHandoff = await db.handoff.findFirstOrThrow({
          where: { bookingId: expiredBooking.id, category: 'expired_hold' },
        });
        const expiredAlert = await db.staffAlert.findUniqueOrThrow({
          where: { handoffId: expiredHandoff.id },
        });
        expect(expiredAlert.status).toBe('SENT');
        expect(expiredAlert.recipientEmail).toBe(`desk-a-${runSuffix}@sunrisetest.invalid`);
        expect(expiredAlert.bodyText).toContain('******2233');
        expect(expiredAlert.bodyText).not.toContain('9866112233');
      } finally {
        clockNow = fixedNow;
        await alerts.waitForIdle();
      }
    });

    it('sends one minimal-PII staff email alert with booking_ref and hold expiry when a booking request is saved without duplicate emails', async () => {
      const { app: testApp, prisma: db, alertsService: alerts } = requireApp();
      await alerts.waitForIdle();
      capturedEmails = [];

      let releaseEmailSend: (() => void) | undefined;
      let emailFinished = false;
      const emailGate = new Promise<void>((resolve) => {
        releaseEmailSend = resolve;
      });
      emailBehavior = async () => {
        await emailGate;
        emailFinished = true;
        return { ok: true, messageId: `booking-msg-${crypto.randomUUID().slice(0, 6)}` };
      };

      try {
        const quoteRes = await request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-04-18', nights: 2, guests: 2, rooms: 1 });
        const quoteId = (quoteRes.body as { quote_id: string }).quote_id;

        const bookRes = await request(testApp).post('/booking').set('x-api-key', hotelAKey).send({
          quote_id: quoteId,
          name: 'Rohan Kulkarni',
          phone: '9855119988',
        });

        expect(bookRes.status).toBe(200);
        expect(bookRes.body).toMatchObject({ saved: true, status: 'REQUESTED' });
        // HTTP response returned BEFORE email delivery finished.
        expect(emailFinished).toBe(false);

        const bookingRef = (bookRes.body as { booking_ref: string }).booking_ref;
        const bookingRow = await db.booking.findUniqueOrThrow({
          where: { bookingRef },
        });

        const bookingAlert = await db.staffAlert.findUniqueOrThrow({
          where: { bookingId: bookingRow.id },
        });
        expect(bookingAlert.hotelId).toBe(hotelAId);
        expect(bookingAlert.priority).toBe('HIGH');
        expect(bookingAlert.subject).toBe(
          `[HIGH PRIORITY] Step 4 Test Hotel A - Booking Request (${bookingRef})`,
        );
        expect(bookingAlert.bodyText).toContain(`Booking Ref: ${bookingRef}`);
        expect(bookingAlert.bodyText).toContain('Hold Expires:');
        expect(bookingAlert.bodyText).toContain('IST');
        expect(bookingAlert.bodyText).toContain('(15 min)');
        expect(bookingAlert.bodyText).toContain('******9988');
        expect(bookingAlert.bodyText).not.toContain('9855119988');
        expect(bookingAlert.bodyText).not.toContain('Rohan Kulkarni');

        // Release mocked email delivery and ensure exactly one email is sent to Hotel A only.
        releaseEmailSend?.();
        await alerts.waitForIdle();
        expect(emailFinished).toBe(true);

        const sentAlert = await db.staffAlert.findUniqueOrThrow({
          where: { id: bookingAlert.id },
        });
        expect(sentAlert.status).toBe('SENT');

        const matchingSent = capturedEmails.filter(
          (email) => email.idempotencyKey === `staff-alert-${bookingAlert.id}`,
        );
        expect(matchingSent).toHaveLength(1);
        expect(matchingSent[0]?.to).toBe(`desk-a-${runSuffix}@sunrisetest.invalid`);
        expect(matchingSent[0]?.subject).toContain(bookingRef);
        expect(matchingSent[0]?.text).toContain('Hold Expires:');

        // Same-quote retry must NOT create a second alert or send another email.
        const retryBook = await request(testApp).post('/booking').set('x-api-key', hotelAKey).send({
          quote_id: quoteId,
          name: 'Rohan Kulkarni',
          phone: '9855119988',
        });
        expect(retryBook.body).toMatchObject({
          duplicate: true,
          saved: false,
          booking_ref: bookingRef,
        });

        await alerts.waitForIdle();
        const extraMaint = await alerts.processPendingAlerts(clockNow);
        expect(extraMaint.sent).toBe(0);
        expect(
          await db.staffAlert.count({
            where: { bookingId: bookingRow.id },
          }),
        ).toBe(1);
        expect(
          capturedEmails.filter(
            (email) => email.idempotencyKey === `staff-alert-${bookingAlert.id}`,
          ),
        ).toHaveLength(1);

        // Database unique constraint also blocks duplicate alert rows for the same bookingId.
        await expect(
          db.staffAlert.create({
            data: {
              hotelId: hotelAId,
              bookingId: bookingRow.id,
              recipientEmail: `desk-a-${runSuffix}@sunrisetest.invalid`,
              priority: 'HIGH',
              subject: 'Duplicate test',
              bodyText: 'Should fail unique index',
            },
          }),
        ).rejects.toThrow();
      } finally {
        releaseEmailSend?.();
        emailBehavior = () =>
          Promise.resolve({
            ok: true,
            messageId: `mock-${crypto.randomUUID().slice(0, 8)}`,
          });
        await alerts.waitForIdle();
      }
    });
  });

  describe('Step 8 Part A: Staff authentication, per-hotel dashboard APIs, confirmation, and resolve workflows', () => {
    it('hashes passwords, creates HttpOnly sessions, rate-limits brute force, blocks voice API keys, isolates hotels, confirms/expires holds safely, and resolves items', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const staffAEmail = `staff-a-${runSuffix}@sunrisetest.invalid`;
      const staffBEmail = `staff-b-${runSuffix}@pinetest.invalid`;
      const staffPassA = `PassA-${runSuffix}!`;
      const staffPassB = `PassB-${runSuffix}!`;

      const [passHashA, passHashB] = await Promise.all([
        hashPassword(staffPassA),
        hashPassword(staffPassB),
      ]);

      await db.staffUser.createMany({
        data: [
          {
            hotelId: hotelAId,
            email: staffAEmail,
            name: 'Staff A',
            passwordHash: passHashA,
            role: 'STAFF',
          },
          {
            hotelId: hotelBId,
            email: staffBEmail,
            name: 'Staff B',
            passwordHash: passHashB,
            role: 'MANAGER',
          },
        ],
      });

      // 1. No public sign-up exists; unauthenticated calls and voice x-api-key must be rejected on dashboard APIs.
      const signupAttempt = await request(testApp)
        .post('/dashboard/auth/signup')
        .send({ email: 'hacker@test.invalid', password: 'Password123!' });
      expect([401, 404]).toContain(signupAttempt.status);

      const dashboardEndpoints = [
        { method: 'get' as const, path: '/dashboard/auth/me' },
        { method: 'get' as const, path: '/dashboard/bookings' },
        {
          method: 'post' as const,
          path: `/dashboard/bookings/${crypto.randomUUID()}/confirm`,
        },
        { method: 'get' as const, path: '/dashboard/handoffs' },
        {
          method: 'post' as const,
          path: `/dashboard/handoffs/${crypto.randomUUID()}/resolve`,
        },
        { method: 'get' as const, path: '/dashboard/service-requests' },
        {
          method: 'post' as const,
          path: `/dashboard/service-requests/${crypto.randomUUID()}/resolve`,
        },
      ];

      for (const ep of dashboardEndpoints) {
        const unauthRes = await request(testApp)[ep.method](ep.path);
        expect(unauthRes.status).toBe(401);

        const voiceKeyRes = await request(testApp)[ep.method](ep.path).set('x-api-key', hotelAKey);
        expect(voiceKeyRes.status).toBe(401);
      }

      // 2. Create real bookings, handoffs, and service requests in both Hotel A and Hotel B via existing endpoints.
      const [qA, qAExp, qB] = await Promise.all([
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-05-10', nights: 1, guests: 2, rooms: 1 }),
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'suite', date: '2027-05-12', nights: 1, guests: 2, rooms: 1 }),
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelBKey)
          .send({ room: 'cottage', date: '2027-05-10', nights: 1, guests: 2, rooms: 1 }),
      ]);

      const [bookA, bookAExp, bookB] = await Promise.all([
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (qA.body as { quote_id: string }).quote_id,
            name: 'Dashboard Guest A',
            phone: '9855001101',
          }),
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({
            quote_id: (qAExp.body as { quote_id: string }).quote_id,
            name: 'Expiring Guest A',
            phone: '9855001102',
          }),
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelBKey)
          .send({
            quote_id: (qB.body as { quote_id: string }).quote_id,
            name: 'Dashboard Guest B',
            phone: '9855002201',
          }),
      ]);

      const bookARef = (bookA.body as { booking_ref: string }).booking_ref;
      const bookAExpRef = (bookAExp.body as { booking_ref: string }).booking_ref;
      const bookBRef = (bookB.body as { booking_ref: string }).booking_ref;

      const [bookARow, bookAExpRow, bookBRow] = await Promise.all([
        db.booking.findUniqueOrThrow({ where: { bookingRef: bookARef } }),
        db.booking.findUniqueOrThrow({ where: { bookingRef: bookAExpRef } }),
        db.booking.findUniqueOrThrow({ where: { bookingRef: bookBRef } }),
      ]);

      // Push only bookAExpRow into expiry slightly after clockNow, while keeping bookARow active via explicit future hold.
      await db.booking.update({
        where: { id: bookAExpRow.id },
        data: { holdExpiresAt: new Date(clockNow.getTime() - 60_000) },
      });

      const [handoffA, handoffB, reqA, reqB] = await Promise.all([
        request(testApp).post('/handoff').set('x-api-key', hotelAKey).send({
          category: 'early_checkin',
          details: 'Guest arriving at 9 AM (Hotel A)',
          phone: '9855001101',
        }),
        request(testApp).post('/handoff').set('x-api-key', hotelBKey).send({
          category: 'wedding',
          details: 'Wedding lawn inquiry (Hotel B)',
          phone: '9855002201',
        }),
        request(testApp).post('/requests/housekeeping').set('x-api-key', hotelAKey).send({
          details: 'Send 2 extra pillows to Hotel A room 105',
          room_no: '105',
        }),
        request(testApp).post('/requests/complaint').set('x-api-key', hotelBKey).send({
          details: 'Hot water slow in Hotel B cottage 3',
          room_no: '3',
        }),
      ]);

      const handoffAId = (handoffA.body as { handoff_id: string }).handoff_id;
      const handoffBId = (handoffB.body as { handoff_id: string }).handoff_id;
      const reqAId = (reqA.body as { request_id: string }).request_id;
      const reqBId = (reqB.body as { request_id: string }).request_id;

      // 3. Invalid email and invalid password give identical 401; 5 failures trigger account lockout (429).
      const unknownEmailRes = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: `nobody-${runSuffix}@test.invalid`, password: 'WrongPassword1!' });
      const wrongPassRes = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffAEmail, password: 'WrongPassword1!' });
      expect(unknownEmailRes.status).toBe(401);
      expect(wrongPassRes.status).toBe(401);
      expect(unknownEmailRes.body).toEqual(wrongPassRes.body);

      for (let i = 0; i < 4; i += 1) {
        const failRes = await request(testApp)
          .post('/dashboard/auth/login')
          .send({ email: staffBEmail, password: 'WrongPassword1!' });
        expect(failRes.status).toBe(401);
      }
      const fifthFail = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffBEmail, password: 'WrongPassword1!' });
      expect(fifthFail.status).toBe(429);

      // Even the right password for Hotel B is now locked out until the lockout window passes.
      const lockedOutRightPass = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffBEmail, password: staffPassB });
      expect(lockedOutRightPass.status).toBe(429);

      // Clear Staff B lock and verify IP rate limiter separately.
      await db.loginAttempt.deleteMany({ where: { scopeKey: `email:${staffBEmail}` } });
      const ipLimitedApp = createApp({
        prisma: db,
        logger: createLogger(true),
        now: () => clockNow,
        loginRateLimitMax: 2,
      });
      await request(ipLimitedApp)
        .post('/dashboard/auth/login')
        .send({ email: `ip1-${runSuffix}@test.invalid`, password: 'bad' });
      await request(ipLimitedApp)
        .post('/dashboard/auth/login')
        .send({ email: `ip2-${runSuffix}@test.invalid`, password: 'bad' });
      const ipBlocked = await request(ipLimitedApp)
        .post('/dashboard/auth/login')
        .send({ email: staffAEmail, password: staffPassA });
      expect(ipBlocked.status).toBe(429);

      // 4. Valid login on HTTPS / production issues HttpOnly + SameSite=Lax + Secure cookie and hashes DB session token.
      const prodApp = createApp({
        prisma: db,
        logger: createLogger(true),
        now: () => clockNow,
        nodeEnv: 'production',
      });
      const loginRes = await request(prodApp)
        .post('/dashboard/auth/login')
        .send({ email: staffAEmail, password: staffPassA });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body).toMatchObject({
        authenticated: true,
        user: { email: staffAEmail, name: 'Staff A', role: 'STAFF' },
        hotel: { id: hotelAId },
      });

      const setCookies = loginRes.headers['set-cookie'] as string | string[] | undefined;
      const rawCookieHeader: string | undefined = Array.isArray(setCookies)
        ? setCookies[0]
        : setCookies;
      expect(rawCookieHeader).toBeTruthy();
      expect(rawCookieHeader).toContain('hr_staff_session=');
      expect(rawCookieHeader).toContain('HttpOnly');
      expect(rawCookieHeader).toContain('SameSite=Lax');
      expect(rawCookieHeader).toContain('Secure');

      const cookiePair: string = (rawCookieHeader ?? '').split(';')[0] ?? '';
      const rawToken: string = cookiePair.split('=')[1] ?? '';
      const dbSession = await db.staffSession.findFirstOrThrow({
        where: { hotelId: hotelAId, tokenHash: hashApiKey(rawToken) },
      });
      expect(dbSession.tokenHash).not.toBe(rawToken);

      // Staff session cookie MUST NOT authenticate voice-agent endpoints.
      const voiceWithCookie = await request(testApp)
        .post('/quote')
        .set('Cookie', cookiePair)
        .send({ room: 'deluxe', date: '2027-05-10', nights: 1, guests: 2, rooms: 1 });
      expect(voiceWithCookie.status).toBe(401);

      // 5. Logged-in Hotel A staff sees ONLY Hotel A records (ignores spoofed hotelId query params).
      const bookingsListRes = await request(testApp)
        .get(`/dashboard/bookings?hotelId=${hotelBId}`)
        .set('Cookie', cookiePair);
      expect(bookingsListRes.status).toBe(200);
      const listedBookings = (
        bookingsListRes.body as {
          bookings: Array<{
            id: string;
            booking_ref: string;
            status: string;
            hold_expires_at: string | null;
          }>;
        }
      ).bookings;
      expect(
        listedBookings.some((b) => b.booking_ref === bookARef && b.hold_expires_at !== null),
      ).toBe(true);
      expect(listedBookings.some((b) => b.booking_ref === bookBRef)).toBe(false);
      // Expired hold on Hotel A was safely released during dashboard load!
      const listedExp = listedBookings.find((b) => b.id === bookAExpRow.id);
      expect(listedExp?.status).toBe('EXPIRED');

      const handoffsListRes = await request(testApp)
        .get('/dashboard/handoffs')
        .set('Cookie', cookiePair);
      expect(handoffsListRes.status).toBe(200);
      const listedHandoffs = (
        handoffsListRes.body as {
          handoffs: Array<{ id: string; category: string; priority: string; status: string }>;
        }
      ).handoffs;
      expect(listedHandoffs.some((h) => h.id === handoffAId && h.priority === 'NORMAL')).toBe(true);
      expect(listedHandoffs.some((h) => h.category === 'expired_hold')).toBe(true);
      expect(listedHandoffs.some((h) => h.id === handoffBId)).toBe(false);

      const reqListRes = await request(testApp)
        .get('/dashboard/service-requests')
        .set('Cookie', cookiePair);
      expect(reqListRes.status).toBe(200);
      const listedReqs = (
        reqListRes.body as {
          service_requests: Array<{ id: string; priority: string; status: string }>;
        }
      ).service_requests;
      expect(listedReqs.some((r) => r.id === reqAId && r.status === 'OPEN')).toBe(true);
      expect(listedReqs.some((r) => r.id === reqBId)).toBe(false);

      // 6. Cross-hotel mutations return 404 and leave Hotel B untouched.
      const crossConfirm = await request(testApp)
        .post(`/dashboard/bookings/${bookBRow.id}/confirm`)
        .set('Cookie', cookiePair);
      expect(crossConfirm.status).toBe(404);
      const hotelBBookingAfter = await db.booking.findUniqueOrThrow({ where: { id: bookBRow.id } });
      expect(hotelBBookingAfter.status).toBe('REQUESTED');

      const crossResolveHandoff = await request(testApp)
        .post(`/dashboard/handoffs/${handoffBId}/resolve`)
        .set('Cookie', cookiePair);
      expect(crossResolveHandoff.status).toBe(404);
      expect((await db.handoff.findUniqueOrThrow({ where: { id: handoffBId } })).status).toBe(
        'OPEN',
      );

      const crossResolveReq = await request(testApp)
        .post(`/dashboard/service-requests/${reqBId}/resolve`)
        .set('Cookie', cookiePair);
      expect(crossResolveReq.status).toBe(404);
      expect((await db.serviceRequest.findUniqueOrThrow({ where: { id: reqBId } })).status).toBe(
        'OPEN',
      );

      // 7. Confirm active Hotel A booking safely, reject expired hold confirm (409), and release stale un-reaped hold on direct confirm.
      const confirmExpRes = await request(testApp)
        .post(`/dashboard/bookings/${bookAExpRow.id}/confirm`)
        .set('Cookie', cookiePair);
      expect(confirmExpRes.status).toBe(409);

      const qStale = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-05-18', nights: 1, guests: 1, rooms: 1 });
      const bStale = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({
          quote_id: (qStale.body as { quote_id: string }).quote_id,
          name: 'Stale Hold Guest',
          phone: '9855001109',
        });
      const staleRow = await db.booking.findUniqueOrThrow({
        where: { bookingRef: (bStale.body as { booking_ref: string }).booking_ref },
      });
      await db.booking.update({
        where: { id: staleRow.id },
        data: { holdExpiresAt: new Date(clockNow.getTime() - 10_000) },
      });
      const confirmStaleRes = await request(testApp)
        .post(`/dashboard/bookings/${staleRow.id}/confirm`)
        .set('Cookie', cookiePair);
      expect(confirmStaleRes.status).toBe(409);
      const staleAfterConfirm = await db.booking.findUniqueOrThrow({ where: { id: staleRow.id } });
      expect(staleAfterConfirm.status).toBe('EXPIRED');
      expect(staleAfterConfirm.holdReleasedAt).toEqual(clockNow);
      const staleExpiredHandoff = await db.handoff.findFirst({
        where: { bookingId: staleRow.id, category: 'expired_hold' },
      });
      expect(staleExpiredHandoff).not.toBeNull();

      const confirmActiveRes = await request(testApp)
        .post(`/dashboard/bookings/${bookARow.id}/confirm`)
        .set('Cookie', cookiePair);
      expect(confirmActiveRes.status).toBe(200);
      expect(confirmActiveRes.body).toMatchObject({
        confirmed: true,
        booking_ref: bookARef,
        status: 'CONFIRMED',
      });
      const confirmedRow = await db.booking.findUniqueOrThrow({ where: { id: bookARow.id } });
      expect(confirmedRow.status).toBe('CONFIRMED');
      expect(confirmedRow.holdExpiresAt).toBeNull();
      expect(confirmedRow.confirmedBy).toBe(staffAEmail);

      const resolveHandoffRes = await request(testApp)
        .post(`/dashboard/handoffs/${handoffAId}/resolve`)
        .set('Cookie', cookiePair);
      expect(resolveHandoffRes.status).toBe(200);
      expect(resolveHandoffRes.body).toMatchObject({
        resolved: true,
        item: { id: handoffAId, status: 'RESOLVED' },
      });

      const resolveReqRes = await request(testApp)
        .post(`/dashboard/service-requests/${reqAId}/resolve`)
        .set('Cookie', cookiePair);
      expect(resolveReqRes.status).toBe(200);
      expect(resolveReqRes.body).toMatchObject({
        resolved: true,
        item: { id: reqAId, status: 'COMPLETED' },
      });

      // 8. Logout revokes DB session and clears cookie; replaying the old cookie returns 401.
      const logoutRes = await request(testApp)
        .post('/dashboard/auth/logout')
        .set('Cookie', cookiePair);
      expect(logoutRes.status).toBe(200);

      const replayAfterLogout = await request(testApp)
        .get('/dashboard/bookings')
        .set('Cookie', cookiePair);
      expect(replayAfterLogout.status).toBe(401);
    });
  });

  describe('Step 8 Part B: Date-wise rates/availability, hotel FAQs management, and Bolna call transcripts webhook', () => {
    it('isolates hotel rates, enforces floor <= rate & non-negative & booked floor, hides floor prices from voice APIs, and leaves existing quotes/bookings untouched', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const staffEmailA = `rates-a-${runSuffix}@sunrisetest.invalid`;
      const staffEmailB = `rates-b-${runSuffix}@pinetest.invalid`;
      const passA = `RatesA-${runSuffix}!`;
      const passB = `RatesB-${runSuffix}!`;
      const [hashA, hashB] = await Promise.all([hashPassword(passA), hashPassword(passB)]);

      await db.staffUser.createMany({
        data: [
          { hotelId: hotelAId, email: staffEmailA, name: 'Rates A', passwordHash: hashA },
          { hotelId: hotelBId, email: staffEmailB, name: 'Rates B', passwordHash: hashB },
        ],
      });

      // Unauthenticated and voice x-api-key requests must fail on all Part B dashboard endpoints.
      for (const ep of [
        { method: 'get' as const, path: '/dashboard/rates' },
        { method: 'put' as const, path: '/dashboard/rates' },
        { method: 'get' as const, path: '/dashboard/faqs' },
        { method: 'post' as const, path: '/dashboard/faqs' },
        { method: 'get' as const, path: '/dashboard/calls' },
      ]) {
        expect((await request(testApp)[ep.method](ep.path)).status).toBe(401);
        expect(
          (await request(testApp)[ep.method](ep.path).set('x-api-key', hotelAKey)).status,
        ).toBe(401);
      }

      const loginA = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffEmailA, password: passA });
      expect(loginA.status).toBe(200);
      const cookieA =
        ((loginA.headers['set-cookie'] as string[] | undefined)?.[0] ?? '').split(';')[0] ?? '';

      const loginB = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffEmailB, password: passB });
      expect(loginB.status).toBe(200);
      const cookieB =
        ((loginB.headers['set-cookie'] as string[] | undefined)?.[0] ?? '').split(';')[0] ?? '';

      // Create an existing booking on 2027-06-10 (2 rooms of deluxe @ 2800) and an active quote on 2027-06-11.
      const qBooked = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-06-10', nights: 1, guests: 2, rooms: 2 });
      expect(qBooked.status).toBe(200);
      // Voice quote must NEVER expose floor price.
      expect(JSON.stringify(qBooked.body).toLowerCase()).not.toContain('floor');

      const bExisting = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({
          quote_id: (qBooked.body as { quote_id: string }).quote_id,
          name: 'Rate Snapshot Guest',
          phone: '9871112200',
        });
      const existingRef = (bExisting.body as { booking_ref: string }).booking_ref;

      const qActive = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-06-11', nights: 1, guests: 2, rooms: 1 });
      const activeQuoteCode = (qActive.body as { quote_id: string }).quote_id;

      // Logged-in Hotel A staff views Hotel A rates (with floor prices); Hotel B stays hidden.
      const ratesA = await request(testApp)
        .get('/dashboard/rates?start_date=2027-06-10&days=3')
        .set('Cookie', cookieA);
      expect(ratesA.status).toBe(200);
      const ratesABody = ratesA.body as {
        room_types: Array<{ id: string; code: string; floor_rate: number }>;
        rates: Array<{
          room_type_id: string;
          room_code: string;
          date: string;
          rate: number;
          floor_rate: number;
          booked_rooms: number;
          total_rooms: number;
        }>;
      };
      expect(ratesABody.room_types.some((r) => r.code === 'deluxe' && r.floor_rate === 2500)).toBe(
        true,
      );
      expect(ratesABody.room_types.some((r) => r.code === 'cottage')).toBe(false);

      const june10Row = ratesABody.rates.find(
        (r) => r.room_code === 'deluxe' && r.date === '2027-06-10',
      );
      expect(june10Row).toMatchObject({
        rate: 2800,
        floor_rate: 2500,
        booked_rooms: 2,
        total_rooms: 4,
      });

      // Validation: floor > rate, negative values, and availability < booked_rooms must fail.
      const floorAboveRate = await request(testApp)
        .put('/dashboard/rates')
        .set('Cookie', cookieA)
        .send({
          room_type_id: hotelADeluxeId,
          start_date: '2027-06-10',
          rate: 3000,
          floor_rate: 3200,
          bargain_step: 100,
          total_rooms: 4,
        });
      expect(floorAboveRate.status).toBe(400);

      const negativeVal = await request(testApp)
        .put('/dashboard/rates')
        .set('Cookie', cookieA)
        .send({
          room_type_id: hotelADeluxeId,
          start_date: '2027-06-10',
          rate: -100,
          floor_rate: 0,
          bargain_step: 50,
          total_rooms: 4,
        });
      expect(negativeVal.status).toBe(400);

      const belowBooked = await request(testApp)
        .put('/dashboard/rates')
        .set('Cookie', cookieA)
        .send({
          room_type_id: hotelADeluxeId,
          start_date: '2027-06-10',
          end_date: '2027-06-11',
          rate: 3600,
          floor_rate: 3100,
          bargain_step: 200,
          total_rooms: 1,
        });
      expect(belowBooked.status).toBe(409);

      // Transaction rolled back atomically: 2027-06-11 must NOT have been changed either.
      const unchangedJun11Inv = await db.roomDailyInventory.findUnique({
        where: {
          roomTypeId_date: {
            roomTypeId: hotelADeluxeId,
            date: new Date('2027-06-11T00:00:00.000Z'),
          },
        },
      });
      expect(unchangedJun11Inv).toBeNull();

      // Cross-hotel edit must return 404.
      const hotelBRatesRes = await request(testApp).get('/dashboard/rates').set('Cookie', cookieB);
      const hotelBRoomId =
        (hotelBRatesRes.body as { room_types: Array<{ id: string }> }).room_types[0]?.id ?? '';
      expect(hotelBRoomId.length).toBeGreaterThan(0);
      const crossHotelRateEdit = await request(testApp)
        .put('/dashboard/rates')
        .set('Cookie', cookieA)
        .send({
          room_type_id: hotelBRoomId,
          start_date: '2027-06-10',
          rate: 9999,
          floor_rate: 8000,
          bargain_step: 100,
          total_rooms: 5,
        });
      expect(crossHotelRateEdit.status).toBe(404);

      // Valid rate + availability edit succeeds and applies ONLY to new quotes.
      const validEdit = await request(testApp).put('/dashboard/rates').set('Cookie', cookieA).send({
        room_type_id: hotelADeluxeId,
        start_date: '2027-06-10',
        end_date: '2027-06-11',
        rate: 3600,
        floor_rate: 3100,
        bargain_step: 250,
        total_rooms: 6,
        is_closed: false,
      });
      expect(validEdit.status).toBe(200);
      expect(validEdit.body).toMatchObject({ updated: true });

      const [existingBookingRow, existingQuoteRow] = await Promise.all([
        db.booking.findUniqueOrThrow({ where: { bookingRef: existingRef } }),
        db.quote.findUniqueOrThrow({ where: { quoteCode: activeQuoteCode } }),
      ]);
      expect(existingBookingRow.ratePerNightPaise).toBe(280000);
      expect(existingBookingRow.totalAmountPaise).toBe(560000);
      expect(existingQuoteRow.quotedRatePaise).toBe(280000);
      expect(existingQuoteRow.totalAmountPaise).toBe(280000);

      const freshQuoteAfterEdit = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-06-11', nights: 1, guests: 2, rooms: 1 });
      expect(freshQuoteAfterEdit.body).toMatchObject({
        available: true,
        rate_per_night: 3600,
        total_amount: 3600,
      });
      expect(JSON.stringify(freshQuoteAfterEdit.body).toLowerCase()).not.toContain('floor');

      // Voice bargain response must also never contain floor price.
      const freshBargain = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelAKey)
        .send({ quote_id: (freshQuoteAfterEdit.body as { quote_id: string }).quote_id });
      expect(freshBargain.body).toMatchObject({ rate_per_night: 3350, final: false });
      expect(JSON.stringify(freshBargain.body).toLowerCase()).not.toContain('floor');

      // FAQ CRUD + isolation + live voice tool sync.
      const createFaqRes = await request(testApp)
        .post('/dashboard/faqs')
        .set('Cookie', cookieA)
        .send({
          topic: 'spa_timings',
          keywords: ['spa', 'massage', 'wellness'],
          question: 'When is the spa open?',
          answer: 'Hotel A spa is open daily from 10 AM to 8 PM.',
          is_active: true,
        });
      expect(createFaqRes.status).toBe(201);
      const createdFaqId = (createFaqRes.body as { faq: { id: string } }).faq.id;

      const voiceFaqMatch = await request(testApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'Is spa massage open?' });
      expect(voiceFaqMatch.body).toMatchObject({
        found: true,
        topic: 'spa_timings',
        answer: 'Hotel A spa is open daily from 10 AM to 8 PM.',
      });

      const dupTopicRes = await request(testApp)
        .post('/dashboard/faqs')
        .set('Cookie', cookieA)
        .send({
          topic: 'spa_timings',
          keywords: ['spa'],
          question: 'Spa?',
          answer: 'Duplicate topic should fail.',
        });
      expect(dupTopicRes.status).toBe(409);

      // Hotel B cannot view, edit, or delete Hotel A's FAQ.
      const faqsB = await request(testApp).get('/dashboard/faqs').set('Cookie', cookieB);
      expect(
        (faqsB.body as { faqs: Array<{ id: string }> }).faqs.some((f) => f.id === createdFaqId),
      ).toBe(false);
      expect(
        (
          await request(testApp)
            .put(`/dashboard/faqs/${createdFaqId}`)
            .set('Cookie', cookieB)
            .send({
              topic: 'spa_timings',
              keywords: ['spa'],
              question: 'Hacked',
              answer: 'Cross tenant edit blocked.',
            })
        ).status,
      ).toBe(404);
      expect(
        (await request(testApp).delete(`/dashboard/faqs/${createdFaqId}`).set('Cookie', cookieB))
          .status,
      ).toBe(404);

      const updateFaqRes = await request(testApp)
        .put(`/dashboard/faqs/${createdFaqId}`)
        .set('Cookie', cookieA)
        .send({
          topic: 'spa_timings',
          keywords: ['spa'],
          question: 'When is the spa open?',
          answer: 'Spa temporarily closed for renovation.',
          is_active: false,
        });
      expect(updateFaqRes.status).toBe(200);
      expect(
        (await request(testApp).delete(`/dashboard/faqs/${createdFaqId}`).set('Cookie', cookieA))
          .status,
      ).toBe(200);
    });

    it('verifies Bolna webhooks, strips sensitive payloads/keys/logs, masks phones, maps hotel from agent_id, deduplicates retries, and isolates transcripts', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const staffEmailA = `calls-a-${runSuffix}@sunrisetest.invalid`;
      const staffEmailB = `calls-b-${runSuffix}@pinetest.invalid`;
      const passA = `CallsA-${runSuffix}!`;
      const passB = `CallsB-${runSuffix}!`;
      const [hashA, hashB] = await Promise.all([hashPassword(passA), hashPassword(passB)]);

      await db.staffUser.createMany({
        data: [
          { hotelId: hotelAId, email: staffEmailA, name: 'Calls A', passwordHash: hashA },
          { hotelId: hotelBId, email: staffEmailB, name: 'Calls B', passwordHash: hashB },
        ],
      });

      const loginA = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffEmailA, password: passA });
      const cookieA =
        ((loginA.headers['set-cookie'] as string[] | undefined)?.[0] ?? '').split(';')[0] ?? '';
      const loginB = await request(testApp)
        .post('/dashboard/auth/login')
        .send({ email: staffEmailB, password: passB });
      const cookieB =
        ((loginB.headers['set-cookie'] as string[] | undefined)?.[0] ?? '').split(';')[0] ?? '';

      // Unconfigured webhook secret -> 503.
      const unconfiguredApp = createApp({
        prisma: db,
        logger: createLogger(true),
        now: () => clockNow,
      });
      expect(
        (
          await request(unconfiguredApp)
            .post('/webhooks/bolna')
            .send({ id: 'c-503', agent_id: hotelABolnaAgentId, status: 'completed' })
        ).status,
      ).toBe(503);

      // Auth & IP checks: missing secret, wrong secret, hotel API key, session cookie -> 401; IP allowlist enforces Bolna static IPs.
      expect((await request(testApp).post('/webhooks/bolna').send({})).status).toBe(401);
      expect(
        (
          await request(testApp)
            .post('/webhooks/bolna')
            .set('x-webhook-secret', 'wrong-secret')
            .send({ id: 'c-bad', agent_id: hotelABolnaAgentId, status: 'completed' })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(testApp)
            .post('/webhooks/bolna')
            .set('x-api-key', hotelAKey)
            .send({ id: 'c-key', agent_id: hotelABolnaAgentId, status: 'completed' })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(testApp)
            .post('/webhooks/bolna')
            .set('Cookie', cookieA)
            .send({ id: 'c-cookie', agent_id: hotelABolnaAgentId, status: 'completed' })
        ).status,
      ).toBe(401);

      const capturedLogs: Array<{ level: string; msg: string; meta?: Record<string, unknown> }> =
        [];
      const spyLogger: Logger = {
        info: (msg, meta) => capturedLogs.push({ level: 'info', msg, ...(meta ? { meta } : {}) }),
        warn: (msg, meta) => capturedLogs.push({ level: 'warn', msg, ...(meta ? { meta } : {}) }),
        error: (msg, meta) => capturedLogs.push({ level: 'error', msg, ...(meta ? { meta } : {}) }),
      };

      const ipCheckedApp = createApp({
        prisma: db,
        logger: spyLogger,
        now: () => clockNow,
        bolnaWebhookSecret,
        bolnaWebhookAllowedIps: ['13.203.39.153', '13.126.9.249', '13.202.133.53'],
      });

      const blockedIpRes = await request(ipCheckedApp)
        .post('/webhooks/bolna')
        .set('x-webhook-secret', bolnaWebhookSecret)
        .set('X-Forwarded-For', '203.0.113.99')
        .send({ id: `ip-blocked-${runSuffix}`, agent_id: hotelABolnaAgentId, status: 'completed' });
      expect(blockedIpRes.status).toBe(401);

      // Unknown agent_id -> 404.
      const unknownAgentRes = await request(ipCheckedApp)
        .post('/webhooks/bolna')
        .set('x-webhook-secret', bolnaWebhookSecret)
        .set('X-Forwarded-For', '13.203.39.153')
        .send({
          id: `call-unknown-${runSuffix}`,
          agent_id: 'unknown-agent-id',
          status: 'completed',
        });
      expect(unknownAgentRes.status).toBe(404);

      const callIdA = `bolna-call-a-${runSuffix}`;
      // Step 1: initial non-terminal lifecycle event.
      const firstWebhook = await request(ipCheckedApp)
        .post('/webhooks/bolna')
        .set('x-webhook-secret', bolnaWebhookSecret)
        .set('X-Forwarded-For', '13.203.39.153')
        .send({
          id: callIdA,
          agent_id: hotelABolnaAgentId,
          status: 'in-progress',
          conversation_duration: 0,
          transcript: '',
          created_at: '2026-12-25T10:15:00.000Z',
        });
      expect(firstWebhook.status).toBe(200);
      expect(firstWebhook.body).toEqual({
        ok: true,
        call_id: callIdA,
        call_status: 'in-progress',
        deduplicated: false,
      });

      // Step 2: completed webhook carrying extra raw headers, API keys, telephony numbers, and transcript phone numbers.
      const completedWebhook = await request(ipCheckedApp)
        .post('/webhooks/bolna')
        .set('Authorization', `Bearer ${bolnaWebhookSecret}`)
        .set('X-Forwarded-For', '13.126.9.249')
        .send({
          id: callIdA,
          agent_id: hotelABolnaAgentId,
          status: 'completed',
          conversation_duration: 48,
          transcript:
            'user: Call me back on +91 98765-43210 or 9811122334\nagent: Sure, I noted ******3210.',
          created_at: '2026-12-25T10:15:00.000Z',
          updated_at: '2026-12-25T10:15:52.000Z',
          headers: { 'x-api-key': hotelAKey },
          extracted_data: { secret_note: 'should_never_be_saved' },
          telephony_data: {
            duration: 50,
            from_number: '+919876543210',
            to_number: '+919800000000',
            recording_url: 'https://recordings.example/secret.mp3',
          },
        });
      expect(completedWebhook.status).toBe(200);
      expect(completedWebhook.body).toEqual({
        ok: true,
        call_id: callIdA,
        call_status: 'completed',
        deduplicated: true,
      });

      // Step 3: duplicate completed replay & delayed out-of-order event must not duplicate or overwrite completed data.
      const staleReplay = await request(ipCheckedApp)
        .post('/webhooks/bolna')
        .set('x-webhook-secret', bolnaWebhookSecret)
        .set('X-Forwarded-For', '13.202.133.53')
        .send({
          id: callIdA,
          agent_id: hotelABolnaAgentId,
          status: 'call-disconnected',
          conversation_duration: 0,
          transcript: '',
        });
      expect(staleReplay.status).toBe(200);
      expect(staleReplay.body).toMatchObject({
        ok: true,
        call_id: callIdA,
        call_status: 'completed',
        deduplicated: true,
      });

      // Same call id sent with another hotel's agent_id must be rejected with 409.
      const crossAgentConflict = await request(testApp)
        .post('/webhooks/bolna')
        .set('x-webhook-secret', bolnaWebhookSecret)
        .send({
          id: callIdA,
          agent_id: hotelBBolnaAgentId,
          status: 'completed',
        });
      expect(crossAgentConflict.status).toBe(409);

      // Verify exactly one DB record exists, phones are masked, and raw headers/recording URL were dropped.
      const storedCalls = await db.callTranscript.findMany({ where: { bolnaCallId: callIdA } });
      expect(storedCalls).toHaveLength(1);
      expect(storedCalls[0]).toMatchObject({
        hotelId: hotelAId,
        bolnaCallId: callIdA,
        bolnaAgentId: hotelABolnaAgentId,
        status: 'completed',
        durationSeconds: 48,
      });
      expect(storedCalls[0]?.transcript).toContain('******3210');
      expect(storedCalls[0]?.transcript).toContain('******2334');
      expect(storedCalls[0]?.transcript).not.toContain('98765');
      expect(storedCalls[0]?.transcript).not.toContain('9811122334');

      // Logger must never contain raw payload, API key, recording URL, or phone numbers.
      const serializedLogs = JSON.stringify(capturedLogs);
      expect(serializedLogs).not.toContain(hotelAKey);
      expect(serializedLogs).not.toContain('9876543210');
      expect(serializedLogs).not.toContain('9811122334');
      expect(serializedLogs).not.toContain('should_never_be_saved');
      expect(serializedLogs).not.toContain('recordings.example');

      // Dashboard calls endpoint shows masked transcript ONLY to Hotel A, never Hotel B.
      const callsA = await request(testApp).get('/dashboard/calls').set('Cookie', cookieA);
      expect(callsA.status).toBe(200);
      const callsListA = (
        callsA.body as {
          calls: Array<{ bolna_call_id: string; duration_seconds: number; transcript: string }>;
        }
      ).calls;
      expect(
        callsListA.some(
          (c) =>
            c.bolna_call_id === callIdA &&
            c.duration_seconds === 48 &&
            c.transcript.includes('******3210') &&
            !c.transcript.includes('9811122334'),
        ),
      ).toBe(true);

      const callsB = await request(testApp).get('/dashboard/calls').set('Cookie', cookieB);
      expect(
        (callsB.body as { calls: Array<{ bolna_call_id: string }> }).calls.some(
          (c) => c.bolna_call_id === callIdA,
        ),
      ).toBe(false);
    });

    it('enforces per-hotel voice tool burst rate limits across hotel-authenticated routes', async () => {
      const { prisma: db } = requireApp();
      const burstApp = createApp({
        prisma: db,
        logger: createLogger(true),
        toolRateLimitMax: 2,
      });

      const first = await request(burstApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'check in time' });
      expect(first.status).toBe(200);
      expect(first.body).not.toHaveProperty('rate_limited');

      const second = await request(burstApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'wifi password' });
      expect(second.status).toBe(200);
      expect(second.body).not.toHaveProperty('rate_limited');

      const third = await request(burstApp)
        .post('/faq')
        .set('x-api-key', hotelAKey)
        .send({ question: 'parking' });
      expect(third.status).toBe(200);
      expect(third.body).toMatchObject({ rate_limited: true });
      expect(Number(third.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // Hotel B maintains an independent bucket and is not throttled by Hotel A's burst.
      const hotelBFirst = await request(burstApp)
        .post('/faq')
        .set('x-api-key', hotelBKey)
        .send({ question: 'check in time' });
      expect(hotelBFirst.status).toBe(200);
      expect(hotelBFirst.body).not.toHaveProperty('rate_limited');
    });
  });
});
