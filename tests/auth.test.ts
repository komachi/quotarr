import { describe, expect, it } from 'vitest';
import { getCsrf, login, setupTest } from './helpers.js';

describe('local auth', () => {
  it('seeds the admin from env vars', async () => {
    const { app, knex } = await setupTest();
    const admin = await knex('users').where({ username: 'admin' }).first();
    expect(admin.role).toBe('admin');
    expect(admin.password_hash).toMatch(/^\$2[aby]\$/);
    await app.close();
  });

  it('seeds the admin from a bcrypt-hashed ADMIN_PASSWORD', async () => {
    const { app, knex } = await setupTest({
      ADMIN_PASSWORD: '$2b$10$fT392UVHTWDP6c28fccPt.RZMAaoGaIhAHHNrMkzJobFW1tUvm/ZC',
    });
    const admin = await knex('users').where({ username: 'admin' }).first();
    expect(admin.password_hash).toBe(
      '$2b$10$fT392UVHTWDP6c28fccPt.RZMAaoGaIhAHHNrMkzJobFW1tUvm/ZC',
    );
    const { cookie } = await login(app, 'admin', 'test');
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    await app.close();
  });

  it('does not reseed when users already exist', async () => {
    const { app, knex } = await setupTest();
    const { seedAdmin } = await import('../src/server/services/users.js');
    const { loadConfig } = await import('../src/server/config.js');
    await seedAdmin(
      knex,
      loadConfig({
        SESSION_SECRET: 'test-session-secret-0123456789',
        ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
        ADMIN_USERNAME: 'other',
        ADMIN_PASSWORD: 'other-password-123',
      }),
    );
    const count = await knex('users').count('* as n').first();
    expect(Number(count?.n)).toBe(1);
    await app.close();
  });

  it('logs in, returns me, and logs out', async () => {
    const { app } = await setupTest();
    const { cookie, csrf } = await login(app);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().username).toBe('admin');

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(logout.statusCode).toBe(200);

    const after = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(after.statusCode).toBe(401);
    await app.close();
  });

  it('rejects wrong credentials', async () => {
    const { app } = await setupTest();
    const { csrf, cookie } = await getCsrf(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'wrong' },
      headers: { 'x-csrf-token': csrf, cookie },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('enforces CSRF on mutating routes', async () => {
    const { app } = await setupTest();
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin-password-123' },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it('rejects expired sessions', async () => {
    const { app, knex } = await setupTest();
    const { cookie } = await login(app);
    await knex('sessions').update({ expires: '2000-01-01T00:00:00.000Z' });
    const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('enforces roles: viewer cannot manage, admin can', async () => {
    const { app } = await setupTest();
    const admin = await login(app);
    const create = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: { username: 'viewer1', password: 'viewer-password-123', role: 'viewer' },
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(create.statusCode).toBe(200);

    const viewer = await login(app, 'viewer1', 'viewer-password-123');
    const read = await app.inject({
      method: 'GET',
      url: '/api/providers',
      headers: { cookie: viewer.cookie },
    });
    expect(read.statusCode).toBe(200);

    const write = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'nope' },
      headers: { cookie: viewer.cookie, 'x-csrf-token': viewer.csrf },
    });
    expect(write.statusCode).toBe(403);

    const users = await app.inject({
      method: 'GET',
      url: '/api/users',
      headers: { cookie: viewer.cookie },
    });
    expect(users.statusCode).toBe(403);
    await app.close();
  });

  it('protects the last admin', async () => {
    const { app } = await setupTest();
    const admin = await login(app);
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: admin.cookie },
    });
    const id = me.json().id as string;
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/users/${id}`,
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(del.statusCode).toBe(400);
    const demote = await app.inject({
      method: 'PATCH',
      url: `/api/users/${id}`,
      payload: { role: 'viewer' },
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(demote.statusCode).toBe(400);
    await app.close();
  });
});
