import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, keyHint } from '../src/server/keys/crypto.js';

describe('key crypto', () => {
  const key = randomBytes(32);

  it('round-trips a secret', () => {
    const secret = 'sk-super-secret-value-1234567890';
    const blob = encryptSecret(secret, key);
    expect(blob).not.toContain(secret);
    expect(decryptSecret(blob, key)).toBe(secret);
  });

  it('produces unique ciphertexts (random IV)', () => {
    const a = encryptSecret('same', key);
    const b = encryptSecret('same', key);
    expect(a).not.toBe(b);
  });

  it('fails with the wrong key', () => {
    const blob = encryptSecret('secret', key);
    expect(() => decryptSecret(blob, randomBytes(32))).toThrow();
  });

  it('detects tampering', () => {
    const blob = encryptSecret('secret', key);
    const buf = Buffer.from(blob, 'base64');
    buf[buf.length - 1] ^= 0xff;
    expect(() => decryptSecret(buf.toString('base64'), key)).toThrow();
  });

  it('returns the last four characters as hint', () => {
    expect(keyHint('abcdefgh1234')).toBe('1234');
  });
});
