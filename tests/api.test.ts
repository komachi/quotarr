import { afterEach, describe, expect, it, vi } from 'vitest';
import { login, setupTest, stubZaiFetch } from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('provider & key management API', () => {
  it('creates a provider with validated config', async () => {
    const { app } = await setupTest();
    const admin = await login(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        type: 'zai',
        label: 'My z.ai',
        config: { baseUrl: 'https://api.z.ai' },
        apiKey: { value: 'sk-config-test-key' },
      },
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.type).toBe('zai');
    expect(body.config.baseUrl).toBe('https://api.z.ai');
    expect(body.config.usagePath).toBe('/api/monitor/usage/quota/limit');
    expect(body.keys).toHaveLength(1);

    const noKey = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'missing key' },
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(noKey.statusCode).toBe(400);

    const bad = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'nope', label: 'x' },
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it('never leaks secrets and replaces the db key via provider patch', async () => {
    const secret = 'sk-do-not-leak-9876543210';
    const { app } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };

    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: secret } },
      headers,
    });
    expect(provider.statusCode).toBe(200);
    expect(provider.body).not.toContain(secret);
    const created = provider.json();
    expect(created.keys).toHaveLength(1);
    expect(created.keys[0].keyHint).toBe('3210');
    expect(created.keys[0].label).toBeUndefined();

    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(secret);

    const replacement = 'sk-replacement-value-2222';
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${created.id}`,
      payload: { apiKey: { value: replacement } },
      headers,
    });
    expect(patch.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/providers', headers });
    expect(after.json()[0].keys[0].keyHint).toBe('2222');
    expect(after.body).not.toContain(replacement);
    await app.close();
  });

  it('refreshes quotas, persists snapshots, and serves history', async () => {
    vi.stubGlobal('fetch', stubZaiFetch());
    const { app } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };

    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-refresh-test-key' } },
      headers,
    });
    const providerId = provider.json().id as string;

    const refresh = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/refresh`,
      headers,
    });
    expect(refresh.statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const key = list.json()[0].keys[0];
    expect(key.lastStatus).toBe('ok');
    expect(key.latest.status).toBe('ok');
    expect(key.latest.metrics.length).toBeGreaterThanOrEqual(2);

    const history = await app.inject({
      method: 'GET',
      url: `/api/providers/${providerId}/history`,
      headers,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json()).toHaveLength(1);
    expect(history.json()[0].metrics[0].id).toBeTruthy();
    await app.close();
  });

  it('records errors with raw payload when the provider fails', async () => {
    vi.stubGlobal('fetch', stubZaiFetch({ code: 1000, msg: 'bad key' }, 401));
    const { app, knex } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-err-test-key' } },
      headers,
    });
    const providerId = provider.json().id as string;
    await app.inject({ method: 'POST', url: `/api/providers/${providerId}/refresh`, headers });

    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const key = list.json()[0].keys[0];
    expect(key.lastStatus).toBe('error');
    expect(key.lastError).toContain('401');
    expect(key.lastSuccess).toBeNull();

    const snapshot = await knex('quota_snapshots').first();
    expect(snapshot.status).toBe('error');
    expect(JSON.parse(snapshot.raw)).toMatchObject({ code: 1000 });
    await app.close();
  });

  it('keeps the last successful quota when a later refresh fails', async () => {
    vi.stubGlobal('fetch', stubZaiFetch());
    const { app, knex } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-keep-success-test' } },
      headers,
    });
    const providerId = provider.json().id as string;
    await app.inject({ method: 'POST', url: `/api/providers/${providerId}/refresh`, headers });

    // backdate the successful snapshot so the cooldown allows another refresh
    const old = new Date(Date.now() - 120_000).toISOString();
    await knex('quota_snapshots').update({ fetched_at: old });
    vi.stubGlobal('fetch', stubZaiFetch({ code: 1000, msg: 'bad key' }, 401));
    await app.inject({ method: 'POST', url: `/api/providers/${providerId}/refresh`, headers });

    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const key = list.json()[0].keys[0];
    expect(key.latest.status).toBe('error');
    expect(key.lastSuccess.status).toBe('ok');
    expect(key.lastSuccess.metrics.length).toBeGreaterThanOrEqual(2);
    expect(key.lastSuccess.fetchedAt).toBe(old);
    await app.close();
  });

  it('creates provider and db key in one request', async () => {
    const secret = 'sk-unified-create-secret-4242';
    const { app } = await setupTest();
    const admin = await login(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        type: 'zai',
        label: 'Unified',
        config: { baseUrl: 'https://api.z.ai' },
        apiKey: { value: secret },
      },
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0].keyHint).toBe('4242');
    expect(res.body).not.toContain(secret);
    await app.close();
  });

  it('rejects a refresh within one minute of the last poll', async () => {
    vi.stubGlobal('fetch', stubZaiFetch());
    const { app } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-cooldown-test' } },
      headers,
    });
    const providerId = provider.json().id as string;
    const first = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/refresh`,
      headers,
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/refresh`,
      headers,
    });
    expect(second.statusCode).toBe(429);
    expect(second.json().error).toMatch(/try again in/);
    await app.close();
  });

  it('allows consecutive refreshes when the cooldown is disabled', async () => {
    vi.stubGlobal('fetch', stubZaiFetch());
    const { app } = await setupTest({ REFRESH_COOLDOWN_SECONDS: '0' });
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-no-cooldown-test' } },
      headers,
    });
    const providerId = provider.json().id as string;
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/providers/${providerId}/refresh`,
        headers,
      });
      expect(res.statusCode).toBe(200);
    }
    const meta = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(meta.json().refreshCooldownSeconds).toBe(0);
    await app.close();
  });

  it('edits zai and openrouter endpoints via provider patch', async () => {
    const { app } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const created = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-endpoint-test' } },
      headers,
    });
    const id = created.json().id as string;

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${id}`,
      payload: {
        config: { baseUrl: 'https://open.bigmodel.cn', usagePath: '/api/monitor/v2/usage' },
      },
      headers,
    });
    expect(patch.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    expect(list.json()[0].config.baseUrl).toBe('https://open.bigmodel.cn');
    expect(list.json()[0].config.usagePath).toBe('/api/monitor/v2/usage');

    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${id}`,
      payload: { config: { baseUrl: 'not-a-url' } },
      headers,
    });
    expect(bad.statusCode).toBe(400);

    const or = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'openrouter', label: 'or', apiKey: { value: 'sk-or-endpoint-test' } },
      headers,
    });
    const orPatch = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${or.json().id}`,
      payload: { config: { baseUrl: 'https://openrouter.example.com' } },
      headers,
    });
    expect(orPatch.statusCode).toBe(200);
    await app.close();
  });

  it('serves health and meta publicly', async () => {
    const { app } = await setupTest();
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().ok).toBe(true);
    const meta = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(meta.json().authMode).toBe('local');
    expect(meta.json().providerTypes[0].type).toBe('zai');
    expect(meta.json().csrfToken).toBeTruthy();
    await app.close();
  });
});

describe('expired session cleanup', () => {
  it('prunes expired sessions', async () => {
    const { app, knex } = await setupTest();
    const { pruneExpiredSessions } = await import('../src/server/poller/retention.js');
    const old = new Date(Date.now() - 40 * 86400_000).toISOString();
    await knex('sessions').insert({ sid: 'old', sess: '{}', expires: old });
    await knex('sessions').insert({
      sid: 'new',
      sess: '{}',
      expires: new Date(Date.now() + 3600_000).toISOString(),
    });
    await pruneExpiredSessions(knex);
    const remaining = await knex('sessions');
    expect(remaining.map((r: { sid: string }) => r.sid)).toEqual(['new']);
    await app.close();
  });
});

describe('latest-only snapshot storage', () => {
  it('keeps one success, adds a newer error, and clears the error on next success', async () => {
    vi.stubGlobal('fetch', stubZaiFetch());
    const { app, knex } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const provider = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'zai', label: 'p', apiKey: { value: 'sk-latest-only-test' } },
      headers,
    });
    const providerId = provider.json().id as string;
    const refresh = () =>
      app.inject({ method: 'POST', url: `/api/providers/${providerId}/refresh`, headers });
    const backdate = () =>
      knex('quota_snapshots').update({ fetched_at: new Date(Date.now() - 120_000).toISOString() });

    await refresh();
    expect(
      await knex('quota_snapshots')
        .count('* as n')
        .first()
        .then((r) => Number(r?.n)),
    ).toBe(1);

    await backdate();
    vi.stubGlobal('fetch', stubZaiFetch({ code: 1000, msg: 'bad' }, 401));
    await refresh();
    const rows = await knex('quota_snapshots');
    expect(rows).toHaveLength(2);
    expect(rows.filter((r: { status: string }) => r.status === 'ok')).toHaveLength(1);
    expect(rows.filter((r: { status: string }) => r.status === 'error')).toHaveLength(1);

    await backdate();
    vi.stubGlobal('fetch', stubZaiFetch());
    await refresh();
    const after = await knex('quota_snapshots');
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe('ok');
    await app.close();
  });
});
