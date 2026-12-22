import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadEnv } from '../src/config/env';
import { createLogger } from '../src/lib/logger';

const TEST_API_KEY = 'test-secret-key-123456';

interface LoggedRecord {
  at: string;
  type: string;
  [key: string]: unknown;
}

describe('Hotel Receptionist API (Step 2 baseline parity)', () => {
  let tempDir: string;
  let logFilePath: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-api-test-'));
    logFilePath = path.join(tempDir, 'requests.jsonl');
    app = createApp({
      apiKey: TEST_API_KEY,
      requestsLogPath: logFilePath,
      logger: createLogger(true),
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function readLoggedRecords(): LoggedRecord[] {
    if (!fs.existsSync(logFilePath)) return [];
    return fs
      .readFileSync(logFilePath, 'utf8')
      .trim()
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as LoggedRecord);
  }

  describe('Auth, routing, and payload parsing', () => {
    it('rejects requests without a matching x-api-key', async () => {
      const missing = await request(app).post('/quote').send({});
      expect(missing.status).toBe(401);
      expect(missing.body).toEqual({ error: 'unauthorised' });

      const wrong = await request(app).post('/quote').set('x-api-key', 'wrong-key').send({});
      expect(wrong.status).toBe(401);
      expect(wrong.body).toEqual({ error: 'unauthorised' });
    });

    it('returns 404 for unknown routes or non-POST methods', async () => {
      const getRes = await request(app).get('/quote').set('x-api-key', TEST_API_KEY);
      expect(getRes.status).toBe(404);
      expect(getRes.body).toEqual({ error: 'not found' });

      const postRes = await request(app).post('/unknown').set('x-api-key', TEST_API_KEY).send({});
      expect(postRes.status).toBe(404);
      expect(postRes.body).toEqual({ error: 'not found' });
    });

    it('returns 400 on malformed JSON or non-object JSON bodies', async () => {
      const malformed = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .set('Content-Type', 'application/json')
        .send('{bad json');
      expect(malformed.status).toBe(400);
      expect(malformed.body).toEqual({ error: 'bad request' });

      const arrayBody = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .set('Content-Type', 'application/json')
        .send('[]');
      expect(arrayBody.status).toBe(400);
      expect(arrayBody.body).toEqual({ error: 'bad request' });
    });

    it('returns 413 when JSON payload exceeds 10kb', async () => {
      const largeDetails = 'a'.repeat(12_000);
      const res = await request(app)
        .post('/handoff')
        .set('x-api-key', TEST_API_KEY)
        .send({ category: 'other', details: largeDetails });
      expect(res.status).toBe(413);
      expect(res.body).toEqual({ error: 'payload too large' });
    });
  });

  describe('POST /quote', () => {
    it('creates a quote for valid deluxe and suite requests without exposing floor', async () => {
      const deluxeRes = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'deluxe', date: '2026-12-28', nights: 2, guests: 2 });

      expect(deluxeRes.status).toBe(200);
      expect(deluxeRes.body).toMatchObject({
        available: true,
        rate_per_night: 2800,
        breakfast: true,
      });
      expect(typeof (deluxeRes.body as { quote_id: unknown }).quote_id).toBe('string');
      expect(deluxeRes.body).not.toHaveProperty('floor');

      const suiteRes = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'Suite', date: '2026-12-28', nights: '3', guests: '4', rooms: '2' });

      expect(suiteRes.status).toBe(200);
      expect(suiteRes.body).toMatchObject({
        available: true,
        rate_per_night: 4500,
        breakfast: true,
      });
      expect(suiteRes.body).not.toHaveProperty('floor');
    });

    it('returns group handoff when more than 5 rooms are requested', async () => {
      const res = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'deluxe', date: '2026-12-28', nights: 2, guests: 12, rooms: 6 });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        handoff: true,
        say: 'Group booking: the manager will call back',
      });
    });

    it('returns available: false when rooms exceed total room count', async () => {
      const res = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'suite', date: '2026-12-28', nights: 1, guests: 4, rooms: 4 });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ available: false });
    });

    it('rejects guest counts exceeding room capacity and invalid parameters', async () => {
      const tooManyGuests = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'deluxe', date: '2026-12-28', nights: 2, guests: 3, rooms: 1 });
      expect(tooManyGuests.status).toBe(200);
      expect(tooManyGuests.body).toEqual({ error: 'Max 2 guests per room' });

      const badRoom = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'presidential', date: '2026-12-28', nights: 2, guests: 2 });
      expect(badRoom.status).toBe(200);
      expect(badRoom.body).toEqual({ error: 'Room type must be deluxe or suite' });

      const badNumbers = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'deluxe', date: '2026-12-28', nights: true, guests: 2 });
      expect(badNumbers.status).toBe(200);
      expect(badNumbers.body).toEqual({
        error: 'Need date (YYYY-MM-DD), nights, guests and rooms',
      });
    });
  });

  describe('POST /bargain', () => {
    it('steps price down to the floor without ever going below or exposing floor', async () => {
      const quoteRes = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'deluxe', date: '2026-12-28', nights: 2, guests: 2 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      const first = await request(app)
        .post('/bargain')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id });
      expect(first.status).toBe(200);
      expect(first.body).toEqual({ rate_per_night: 2650, final: false });
      expect(first.body).not.toHaveProperty('floor');

      const second = await request(app)
        .post('/bargain')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id });
      expect(second.status).toBe(200);
      expect(second.body).toEqual({ rate_per_night: 2500, final: true });

      const third = await request(app)
        .post('/bargain')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id });
      expect(third.status).toBe(200);
      expect(third.body).toEqual({ rate_per_night: 2500, final: true });
    });

    it('returns an error when quote_id is missing or unknown', async () => {
      const res = await request(app)
        .post('/bargain')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id: 'missing1' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ error: 'Get a quote first' });
    });
  });

  describe('POST /booking', () => {
    it('saves booking request with bargained rate and never claims confirmed', async () => {
      const quoteRes = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'suite', date: '2026-12-29', nights: 2, guests: 3, rooms: 1 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      await request(app).post('/bargain').set('x-api-key', TEST_API_KEY).send({ quote_id });

      const bookingRes = await request(app)
        .post('/booking')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id, name: 'Aarav Sharma', phone: '9876543210' });

      expect(bookingRes.status).toBe(200);
      expect(bookingRes.body).toEqual({
        saved: true,
        say: 'Request noted, NOT confirmed. Staff will send the booking link.',
      });
      const sayText = (bookingRes.body as { say: string }).say;
      expect(sayText).toContain('NOT confirmed');

      const records = readLoggedRecords();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        type: 'booking_request',
        room: 'suite',
        date: '2026-12-29',
        nights: 2,
        guests: 3,
        rooms: 1,
        price: 4250,
        name: 'Aarav Sharma',
        phone: '9876543210',
      });
    });

    it('rejects unknown quote_id or non-10-digit phone numbers', async () => {
      const quoteRes = await request(app)
        .post('/quote')
        .set('x-api-key', TEST_API_KEY)
        .send({ room: 'deluxe', date: '2026-12-29', nights: 1, guests: 1 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      const badPhone = await request(app)
        .post('/booking')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id, name: 'Priya', phone: '12345' });
      expect(badPhone.status).toBe(200);
      expect(badPhone.body).toEqual({ error: 'Need quote_id, name and 10 digit phone' });

      const missingQuote = await request(app)
        .post('/booking')
        .set('x-api-key', TEST_API_KEY)
        .send({ quote_id: 'nope', name: 'Priya', phone: '9876543210' });
      expect(missingQuote.status).toBe(200);
      expect(missingQuote.body).toEqual({ error: 'Need quote_id, name and 10 digit phone' });
    });
  });

  describe('POST /handoff', () => {
    it('saves handoff request with default optional fields', async () => {
      const res = await request(app)
        .post('/handoff')
        .set('x-api-key', TEST_API_KEY)
        .send({ category: 'housekeeping', details: 'Extra towels needed' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ saved: true, say: 'Passed to the team' });

      const records = readLoggedRecords();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        type: 'handoff',
        category: 'housekeeping',
        details: 'Extra towels needed',
        name: '',
        phone: '',
        room_no: '',
      });
    });

    it('rejects handoff without details', async () => {
      const res = await request(app)
        .post('/handoff')
        .set('x-api-key', TEST_API_KEY)
        .send({ category: 'taxi' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ error: 'Need details' });
    });
  });

  describe('Environment configuration', () => {
    it('throws when API_KEY is missing and parses valid configuration', () => {
      expect(() => loadEnv({ PORT: '3000' })).toThrow(/API_KEY/);

      const config = loadEnv({
        PORT: '4000',
        NODE_ENV: 'test',
        API_KEY: 'my-test-key',
      });
      expect(config).toEqual({
        port: 4000,
        nodeEnv: 'test',
        apiKey: 'my-test-key',
        requestsLogPath: 'requests.jsonl',
      });
    });
  });
});
