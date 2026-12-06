import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT_PREFIX = 'scrypt$';
const SALT_BYTES = 16;
const KEY_BYTES = 32;

export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derived = scryptSync(password, salt, KEY_BYTES).toString('hex');
  return `${SCRYPT_PREFIX}${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (storedHash.startsWith(SCRYPT_PREFIX)) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = scryptSync(password, salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
  // Backwards compatibility for any legacy SHA-256 room hashes persisted prior to upgrade
  const legacyActual = createHash('sha256').update(password).digest();
  const legacyExpected = Buffer.from(storedHash, 'hex');
  return legacyActual.length === legacyExpected.length && timingSafeEqual(legacyActual, legacyExpected);
}

export class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();

  allow(key: string, maxRequests: number, windowMs: number, now = Date.now()): boolean {
    const recent = (this.buckets.get(key) ?? []).filter((timestamp) => now - timestamp < windowMs);
    if (recent.length >= maxRequests) {
      this.buckets.set(key, recent);
      return false;
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return true;
  }

  clearByPrefix(prefix: string): void {
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) this.buckets.delete(key);
    }
  }
}
