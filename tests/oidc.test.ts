import { describe, expect, it } from 'vitest';
import { extractOidcIdentity, mapOidcRole } from '../src/server/auth/oidc.js';
import { loadConfig } from '../src/server/config.js';
import { upsertOidcUser } from '../src/server/services/users.js';
import { setupTest } from './helpers.js';

const roleMap = { admin: ['quotarr-admins'], viewer: ['*'] };

describe('OIDC role mapping', () => {
  it('maps an admin group claim to admin', () => {
    expect(mapOidcRole({ roles: ['quotarr-admins', 'other'] }, 'roles', roleMap)).toBe('admin');
  });

  it('falls back to viewer via wildcard', () => {
    expect(mapOidcRole({ roles: ['someone'] }, 'roles', roleMap)).toBe('viewer');
  });

  it('defaults to viewer when the claim is missing', () => {
    expect(mapOidcRole({}, 'roles', roleMap)).toBe('viewer');
  });

  it('supports string claims and custom claim names', () => {
    expect(mapOidcRole({ groups: 'quotarr-admins' }, 'groups', roleMap)).toBe('admin');
  });

  it('supports explicit viewer groups without wildcard', () => {
    const map = { admin: ['admins'], viewer: ['users'] };
    expect(mapOidcRole({ roles: ['users'] }, 'roles', map)).toBe('viewer');
    expect(mapOidcRole({ roles: ['unknown'] }, 'roles', map)).toBe('viewer');
  });
});

describe('OIDC identity extraction', () => {
  const config = loadConfig({
    SESSION_SECRET: 'test-session-secret-0123456789',
    ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
  });

  it('uses configured claims', () => {
    const identity = extractOidcIdentity(
      { sub: 'subject-1', preferred_username: 'alice', email: 'alice@example.com', name: 'Alice' },
      config,
    );
    expect(identity).toEqual({
      username: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
    });
  });

  it('falls back to sub when username claim is absent', () => {
    const identity = extractOidcIdentity({ sub: 'subject-1' }, config);
    expect(identity.username).toBe('subject-1');
  });
});

describe('OIDC JIT provisioning', () => {
  it('creates a user on first login and updates role on later logins', async () => {
    const { app, knex } = await setupTest();
    const first = await upsertOidcUser(knex, {
      subject: 'oidc-sub-1',
      username: 'bob',
      email: 'bob@example.com',
      displayName: 'Bob',
      role: 'viewer',
    });
    expect(first.source).toBe('oidc');
    expect(first.role).toBe('viewer');

    const second = await upsertOidcUser(knex, {
      subject: 'oidc-sub-1',
      username: 'bob',
      email: 'bob-new@example.com',
      displayName: 'Bob',
      role: 'admin',
    });
    expect(second.id).toBe(first.id);
    expect(second.role).toBe('admin');
    expect(second.email).toBe('bob-new@example.com');

    const rows = await knex('users').where({ oidc_subject: 'oidc-sub-1' });
    expect(rows).toHaveLength(1);
    await app.close();
  });

  it('disambiguates usernames that collide with existing accounts', async () => {
    const { app, knex } = await setupTest();
    const user = await upsertOidcUser(knex, {
      subject: 'oidc-sub-2',
      username: 'admin',
      email: null,
      displayName: null,
      role: 'viewer',
    });
    expect(user.username).not.toBe('admin');
    expect(user.username.startsWith('admin-')).toBe(true);
    await app.close();
  });

  it('rejects local login in oidc mode', async () => {
    const { app } = await setupTest({
      AUTH_MODE: 'oidc',
      OIDC_ISSUER_URL: 'https://idp.example.com',
      OIDC_CLIENT_ID: 'quotarr',
      OIDC_CLIENT_SECRET: 'secret',
    });
    const { getCsrf } = await import('./helpers.js');
    const { csrf, cookie } = await getCsrf(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin-password-123' },
      headers: { 'x-csrf-token': csrf, cookie },
    });
    expect(res.statusCode).toBe(400);
    const users = await app.inject({ method: 'GET', url: '/api/users' });
    expect(users.statusCode).toBe(401);
    await app.close();
  });
});
