import crypto from 'node:crypto';

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export function verifyApiKeyHash(providedKey: string, storedHash: string): boolean {
  const providedHash = Buffer.from(hashApiKey(providedKey), 'hex');
  const expectedHash = Buffer.from(storedHash, 'hex');

  if (providedHash.length !== expectedHash.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedHash, expectedHash);
}
