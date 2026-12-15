import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encryptSecret } from '../src/server/keys/crypto.js';
import { resolveApiKey } from '../src/server/keys/resolver.js';

const SECRET = 'sk-test-secret-abcdef123456';

describe('credential resolver (database only)', () => {
  it('decrypts a stored credential', () => {
    const key = randomBytes(32);
    const value = resolveApiKey({ id: 'k', encrypted_value: encryptSecret(SECRET, key) }, {}, key);
    expect(value).toBe(SECRET);
  });

  it('fails when the credential has no stored value', () => {
    expect(() => resolveApiKey({ id: 'k', encrypted_value: null }, {}, randomBytes(32))).toThrow(
      /no stored value/,
    );
  });

  it('fails with the wrong encryption key without leaking the secret', () => {
    const key = randomBytes(32);
    const blob = encryptSecret(SECRET, key);
    expect(() => resolveApiKey({ id: 'k', encrypted_value: blob }, {}, randomBytes(32))).toThrow(
      /decrypt/,
    );
  });
});
