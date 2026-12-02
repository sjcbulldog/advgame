import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (!password || Buffer.byteLength(password) > 256) throw new Error('Invalid password length');
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$16384$8$1$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const match = /^scrypt\$16384\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(encoded);
  // Unknown accounts still perform the same expensive operation.
  const salt = Buffer.from(match?.[1] ?? '00'.repeat(16), 'hex');
  const expected = Buffer.from(match?.[2] ?? '00'.repeat(32), 'hex');
  const actual = await derive(password, salt);
  return timingSafeEqual(actual, expected) && match !== null;
}
