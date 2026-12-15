import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config.js';
import { decryptSecret, encryptSecret } from '../src/server/keys/crypto.js';

const base = { SESSION_KEY: 'config-test-secret-0123456789' };
const ENC = 'test-encryption-key-0123456789abcdef';

const dir = mkdtempSync(join(tmpdir(), 'quotarr-config-'));
function file(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe('config validation', () => {
  it('refuses to start without a session key', () => {
    expect(() => loadConfig({})).toThrow(/SESSION_KEY/);
  });

  it('rejects short session keys', () => {
    expect(() => loadConfig({ SESSION_KEY: 'short' })).toThrow(/16 characters/);
  });

  it('accepts SESSION_SECRET as an alias', () => {
    const config = loadConfig({
      SESSION_SECRET: 'config-test-secret-0123456789',
      ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
    });
    expect(config.sessionSecret).toBe('config-test-secret-0123456789');
  });

  it('prefers SESSION_KEY over SESSION_SECRET', () => {
    const config = loadConfig({
      SESSION_KEY: 'preferred-secret-0123456789',
      SESSION_SECRET: 'fallback-secret-0123456789',
      ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
    });
    expect(config.sessionSecret).toBe('preferred-secret-0123456789');
  });

  it('rejects encryption keys shorter than 32 characters', () => {
    expect(() => loadConfig({ ...base, ENCRYPTION_KEY: 'too-short' })).toThrow(/ENCRYPTION_KEY/);
  });

  it('accepts long encryption keys and derives a stable 32-byte AES key', () => {
    const longKey = 'a-passphrase-much-longer-than-32-characters-0123456789';
    const config = loadConfig({ ...base, ENCRYPTION_KEY: longKey });
    expect(config.encryptionKey).toBeInstanceOf(Buffer);
    expect(config.encryptionKey?.length).toBe(32);

    const blob = encryptSecret('secret-value', config.encryptionKey!);
    expect(decryptSecret(blob, config.encryptionKey!)).toBe('secret-value');

    const again = loadConfig({ ...base, ENCRYPTION_KEY: longKey });
    expect(decryptSecret(blob, again.encryptionKey!)).toBe('secret-value');
  });

  it('refuses to start without ENCRYPTION_KEY', () => {
    expect(() => loadConfig(base)).toThrow(/ENCRYPTION_KEY/);
  });

  it('reads SESSION_KEY_FILE and ENCRYPTION_KEY_FILE', () => {
    const config = loadConfig({
      SESSION_KEY_FILE: file('session', 'file-session-secret-0123456789\n'),
      ENCRYPTION_KEY_FILE: file('encryption', `${ENC}\n`),
    });
    expect(config.sessionSecret).toBe('file-session-secret-0123456789');
    expect(config.encryptionKey.length).toBe(32);
  });

  it('prefers direct values over _FILE', () => {
    const config = loadConfig({
      ...base,
      SESSION_KEY_FILE: file('session-other', 'other-session-secret-0123456789'),
      ENCRYPTION_KEY: ENC,
      ENCRYPTION_KEY_FILE: file('encryption-other', 'other-encryption-key-0123456789'),
    });
    expect(config.sessionSecret).toBe(base.SESSION_KEY);
    const blob = encryptSecret('x', config.encryptionKey);
    const direct = loadConfig({ ...base, ENCRYPTION_KEY: ENC });
    expect(decryptSecret(blob, direct.encryptionKey)).toBe('x');
  });

  it('reads PG_HOST/PG_USER/PG_DATABASE and PG_PASSWORD_FILE', () => {
    const config = loadConfig({
      ...base,
      ENCRYPTION_KEY: ENC,
      DB_CLIENT: 'pg',
      PG_HOST: 'db.example.com',
      PG_USER: 'quotarr',
      PG_DATABASE: 'quotarr',
      PG_PASSWORD_FILE: file('pgpass', 'file-pg-password\n'),
    });
    expect(config.pg).toMatchObject({
      host: 'db.example.com',
      user: 'quotarr',
      database: 'quotarr',
      password: 'file-pg-password',
    });
  });

  it('reads OIDC_CLIENT_ID_FILE and OIDC_CLIENT_SECRET_FILE', () => {
    const config = loadConfig({
      ...base,
      ENCRYPTION_KEY: ENC,
      AUTH_MODE: 'oidc',
      OIDC_ISSUER_URL: 'https://idp.example.com',
      OIDC_CLIENT_ID_FILE: file('oidc-id', 'client-from-file'),
      OIDC_CLIENT_SECRET_FILE: file('oidc-secret', 'secret-from-file'),
    });
    expect(config.oidc.clientId).toBe('client-from-file');
    expect(config.oidc.clientSecret).toBe('secret-from-file');
  });

  it('fails on unreadable or empty _FILE', () => {
    expect(() =>
      loadConfig({ ...base, ENCRYPTION_KEY: ENC, PG_PASSWORD_FILE: '/nonexistent/pgpass' }),
    ).toThrow(/Cannot read PG_PASSWORD_FILE/);
    expect(() => loadConfig({ ...base, ENCRYPTION_KEY_FILE: file('empty', '  \n') })).toThrow(
      /empty/,
    );
  });
});
