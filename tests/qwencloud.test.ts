import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { qwencloudProvider } from '../src/server/providers/qwencloud/index.js';
import { login, setupTest } from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

type Rec = Record<string, unknown>;

const SUBSCRIPTION = {
  status: 'VALID',
  instanceCode: 'inst-1',
  specCode: 'pro',
  remainingDays: 20,
  startTime: Date.now() - 86400_000,
  endTime: Date.now() + 20 * 86400_000,
  autoRenewFlag: true,
};

const USAGE = {
  per1WeekPercentage: 0.25,
  per1WeekResetTime: Date.now() + 3600_000,
  per1MonthPercentage: 0.4,
  per1MonthResetTime: Date.now() + 86400_000,
};

const QUOTA_CONFIG = { pro: { five_hour: 100, weekly: 1000, monthly: 4000 } };

const SEAT_SUMMARY = {
  ProductCode: 'sfm_tokenplanteams_dp_intl',
  PlanName: 'Token Plan Team',
  SubscriptionGroupList: [
    {
      SpecType: 'pro',
      SubscriptionTotalNumber: 3,
      SubscriptionAssignedNumber: 2,
      EquityList: [
        { EquityType: 'CREDITS', TotalValue: '300000', SurplusValue: '120000', Unit: 'Credits' },
      ],
      NextCycleFlushTime: Date.now() + 86400_000,
    },
  ],
};

const TEAM_TOTALS = { TotalCount: 3, TotalValue: '300000', TotalSurplusValue: '120000' };

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const csWrap = (inner: Rec) => ({
  code: '200',
  successResponse: true,
  data: {
    success: true,
    DataV2: { ret: ['SUCCESS::ok'], data: { code: 'SUCCESS', success: true, data: inner } },
  },
});

const flatWrap = (inner: Rec) => ({
  code: '200',
  successResponse: true,
  data: { Success: true, Code: 'Success', Data: inner },
});

interface StubOptions {
  subscription?: Rec;
  usage?: Rec;
  csAuthErrorOnce?: boolean;
  devicePendingFirst?: boolean;
  deviceSlowDownOnce?: boolean;
  teamAccount?: boolean;
  noIndividual?: boolean;
  emptyTeam?: boolean;
  accessToken?: string;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function stubQwenCloudFetch(opts: StubOptions = {}) {
  let csAuthFailed = false;
  let devicePolled = false;
  return vi.fn(async (url: URL | string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/cli/device/code')) {
      return json({
        Success: true,
        Data: {
          Token: 'dev-token',
          VerificationUrl: 'https://t.qwencloud.com/verify?code=ABC',
          ExpiresIn: 300,
          Interval: 1,
        },
      });
    }
    if (u.includes('/cli/device/token')) {
      if (opts.deviceSlowDownOnce && !devicePolled) {
        devicePolled = true;
        return json({ error: 'slow_down' }, 400);
      }
      if (opts.devicePendingFirst && !devicePolled) {
        devicePolled = true;
        return json({ Data: { Status: 'pending' } });
      }
      return json({
        Data: {
          Status: 'complete',
          Credentials: {
            AccessToken: opts.accessToken ?? 'at-secret-1234',
            ExpireTime: Date.now() + 3600_000,
            User: { email: 'user@example.com' },
          },
        },
      });
    }
    if (u.includes('/data/v2/api.json')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
      if (body.action === 'GetSeatSubscriptionSummary') {
        return json(flatWrap(opts.emptyTeam ? {} : SEAT_SUMMARY));
      }
      if (body.action === 'GetSubscriptionSummary') {
        return json(
          flatWrap(
            opts.emptyTeam
              ? { TotalCount: 0, TotalValue: '0', TotalSurplusValue: '0' }
              : TEAM_TOTALS,
          ),
        );
      }
      return json({
        code: '200',
        successResponse: true,
        data: { cliAccessToken: 'derived-token' },
      });
    }
    if (u.includes('/cli/api.json')) {
      if (opts.csAuthErrorOnce && !csAuthFailed) {
        csAuthFailed = true;
        return json({
          code: '200',
          successResponse: true,
          data: { success: false, errorCode: 'BailianGateway.Login.NotLogined' },
        });
      }
      const body = new URLSearchParams(String(init?.body ?? ''));
      const params = JSON.parse(body.get('params') ?? '{}') as { Api?: string };
      const api = params.Api ?? '';
      if (api.endsWith('/subscription')) {
        if (opts.noIndividual) {
          return json({
            code: '200',
            successResponse: true,
            data: {
              success: true,
              DataV2: {
                ret: ['SUCCESS::ok'],
                data: { msg: 'Success.', code: 'SUCCESS', success: true },
              },
            },
          });
        }
        if (opts.teamAccount) {
          return json({
            code: '200',
            successResponse: true,
            data: {
              success: false,
              errorCode: 'BailianGateway.Team.NotAuthorised',
              errorMsg: 'BailianGateway.Team.NotAuthorised',
              api,
            },
          });
        }
        return json(csWrap(opts.subscription ?? SUBSCRIPTION));
      }
      if (api.endsWith('/usage')) return json(csWrap(opts.usage ?? USAGE));
      if (api.endsWith('/quota-config')) return json(csWrap(QUOTA_CONFIG));
      return json({ error: 'unknown api' }, 404);
    }
    return new Response('not found', { status: 404 });
  });
}

const ctx = (apiKey: string, credentialId: string) => ({
  apiKey,
  config: {},
  signal: AbortSignal.timeout(5000),
  credentialId,
  credentialVersion: 'v1',
});

describe('qwencloud adapter', () => {
  it('derives the cli token and maps weekly/monthly percentage windows', async () => {
    const fetchMock = stubQwenCloudFetch();
    vi.stubGlobal('fetch', fetchMock);
    const result = await qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-happy'));

    const weekly = result.metrics.find((m) => m.id === 'window_weekly_credits');
    expect(weekly).toMatchObject({ percentage: 25, unit: 'credits', windowSeconds: 604800 });
    expect(weekly?.resetsAt).toBeTruthy();
    const monthly = result.metrics.find((m) => m.id === 'window_monthly_credits');
    expect(monthly).toMatchObject({ percentage: 40, unit: 'credits' });
    expect(monthly?.resetsAt).toBeTruthy();
    expect(result.raw).toMatchObject({ subscription: { specCode: 'pro' } });

    const calls = fetchMock.mock.calls;
    const flat = calls.find((c) => String(c[0]).includes('/data/v2/api.json'));
    expect(flat).toBeDefined();
    expect((flat![1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer root-token',
    });
    const cs = calls.find((c) => String(c[0]).includes('/cli/api.json'));
    expect(cs).toBeDefined();
    expect((cs![1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer derived-token',
    });
  });

  it('parses the JSON credential envelope', async () => {
    const fetchMock = stubQwenCloudFetch();
    vi.stubGlobal('fetch', fetchMock);
    const envelope = JSON.stringify({
      access_token: 'envelope-token',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    await qwencloudProvider.fetchQuotas(ctx(envelope, 'adapter-envelope'));
    const flat = fetchMock.mock.calls.find((c) => String(c[0]).includes('/data/v2/api.json'));
    expect(flat).toBeDefined();
    expect((flat![1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer envelope-token',
    });
  });

  it('rejects an expired envelope without calling the API', async () => {
    const fetchMock = stubQwenCloudFetch();
    vi.stubGlobal('fetch', fetchMock);
    const envelope = JSON.stringify({
      access_token: 'expired-token',
      expires_at: '2000-01-01T00:00:00.000Z',
    });
    await expect(qwencloudProvider.fetchQuotas(ctx(envelope, 'adapter-expired'))).rejects.toThrow(
      /expired/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('errors when the subscription is not VALID', async () => {
    vi.stubGlobal(
      'fetch',
      stubQwenCloudFetch({ subscription: { ...SUBSCRIPTION, status: 'EXPIRED' } }),
    );
    await expect(
      qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-invalid-sub')),
    ).rejects.toThrow(/not active/);
  });

  it('errors when no usage windows are returned', async () => {
    vi.stubGlobal('fetch', stubQwenCloudFetch({ usage: {} }));
    await expect(
      qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-no-usage')),
    ).rejects.toThrow(/No usage windows/);
  });

  it('re-derives the cli token once on a gateway session error', async () => {
    const fetchMock = stubQwenCloudFetch({ csAuthErrorOnce: true });
    vi.stubGlobal('fetch', fetchMock);
    const result = await qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-reauth'));
    expect(result.metrics.length).toBeGreaterThanOrEqual(2);
    const flatCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/data/v2/api.json'),
    );
    expect(flatCalls).toHaveLength(2);
  });

  it('auto-detects Team edition and maps absolute seat credits', async () => {
    const fetchMock = stubQwenCloudFetch({ teamAccount: true });
    vi.stubGlobal('fetch', fetchMock);
    const result = await qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-team-auto'));
    const seat = result.metrics.find((m) => m.id === 'team_pro');
    expect(seat).toMatchObject({
      used: 180000,
      limit: 300000,
      remaining: 120000,
      unit: 'credits',
    });
    expect(seat?.resetsAt).toBeTruthy();
    const total = result.metrics.find((m) => m.id === 'team_total');
    expect(total).toMatchObject({ used: 180000, limit: 300000, remaining: 120000 });
    expect((result.raw as { edition: string }).edition).toBe('team');

    // second poll with the same credential skips the personal API (cached edition)
    const before = fetchMock.mock.calls.length;
    await qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-team-auto'));
    const newCalls = fetchMock.mock.calls.slice(before);
    expect(newCalls.some((c) => String(c[0]).includes('/cli/api.json'))).toBe(false);
  });

  it('edition=team skips the personal API entirely', async () => {
    const fetchMock = stubQwenCloudFetch({ teamAccount: true });
    vi.stubGlobal('fetch', fetchMock);
    const result = await qwencloudProvider.fetchQuotas({
      ...ctx('root-token', 'adapter-team-explicit'),
      config: { edition: 'team' },
    });
    expect(result.metrics.find((m) => m.id === 'team_pro')).toBeTruthy();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/cli/api.json'))).toBe(false);
  });

  it('surfaces gateway error codes and explains edition mismatch', async () => {
    vi.stubGlobal('fetch', stubQwenCloudFetch({ teamAccount: true }));
    await expect(
      qwencloudProvider.fetchQuotas({
        ...ctx('root-token', 'adapter-edition-mismatch'),
        config: { edition: 'individual' },
      }),
    ).rejects.toThrow(/Team edition/);
  });

  it('treats SUCCESS-with-no-data as no individual plan and falls back to team', async () => {
    vi.stubGlobal('fetch', stubQwenCloudFetch({ noIndividual: true }));
    const result = await qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-none-auto'));
    expect((result.raw as { edition: string }).edition).toBe('team');
    expect(result.metrics.find((m) => m.id === 'team_pro')).toBeTruthy();
  });

  it('reports a clear error when individual is forced but absent', async () => {
    vi.stubGlobal('fetch', stubQwenCloudFetch({ noIndividual: true }));
    await expect(
      qwencloudProvider.fetchQuotas({
        ...ctx('root-token', 'adapter-none-forced'),
        config: { edition: 'individual' },
      }),
    ).rejects.toThrow(/No active Individual Token Plan/);
  });

  it('reports no subscription when neither edition exists (no zero bars)', async () => {
    vi.stubGlobal('fetch', stubQwenCloudFetch({ noIndividual: true, emptyTeam: true }));
    await expect(
      qwencloudProvider.fetchQuotas(ctx('root-token', 'adapter-no-sub')),
    ).rejects.toThrow(/No active Individual or Team Token Plan subscription/);
  });

  it('reports no team subscription when team is forced but empty', async () => {
    vi.stubGlobal('fetch', stubQwenCloudFetch({ emptyTeam: true }));
    await expect(
      qwencloudProvider.fetchQuotas({
        ...ctx('root-token', 'adapter-no-team'),
        config: { edition: 'team' },
      }),
    ).rejects.toThrow(/No active Team Token Plan subscription/);
  });
});

describe('qwencloud device flow', () => {
  it('starts, polls pending, then completes and creates the provider', async () => {
    const fetchMock = stubQwenCloudFetch({ devicePendingFirst: true });
    vi.stubGlobal('fetch', fetchMock);
    const { app, knex } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };

    const start = await app.inject({
      method: 'POST',
      url: '/api/qwencloud/device/start',
      payload: { label: 'My QwenCloud' },
      headers,
    });
    expect(start.statusCode).toBe(200);
    const { id, verificationUrl } = start.json();
    expect(verificationUrl).toContain('verify');
    const initCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/cli/device/code'));
    expect(String(initCall?.[0])).toContain('scope=usage%3Aread');

    const first = await app.inject({ method: 'GET', url: `/api/qwencloud/device/${id}`, headers });
    expect(first.json().status).toBe('pending');

    await wait(5200);
    const second = await app.inject({ method: 'GET', url: `/api/qwencloud/device/${id}`, headers });
    expect(second.json().status).toBe('pending');

    await wait(5200);
    const third = await app.inject({ method: 'GET', url: `/api/qwencloud/device/${id}`, headers });
    expect(third.json().status).toBe('complete');

    const instances = await knex('provider_instances').where({ type: 'qwencloud' });
    expect(instances).toHaveLength(1);
    expect(instances[0].label).toBe('My QwenCloud');
    const keys = await knex('api_keys').where({ provider_id: instances[0].id });
    expect(keys).toHaveLength(1);
    expect(keys[0].credential_kind).toBe('oauth_token');
    expect(keys[0].expires_at).toBeTruthy();
    expect(keys[0].key_hint).toBe('1234');

    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    expect(list.body).not.toContain('at-secret-1234');
    await app.close();
  });

  it('reconnect replaces the credential of an existing provider', async () => {
    const opts: StubOptions = {};
    vi.stubGlobal('fetch', stubQwenCloudFetch(opts));
    const { app, knex } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };

    const first = await app.inject({
      method: 'POST',
      url: '/api/qwencloud/device/start',
      payload: { label: 'p' },
      headers,
    });
    await wait(5200);
    await app.inject({
      method: 'GET',
      url: `/api/qwencloud/device/${first.json().id}`,
      headers,
    });
    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const providerId = list.json()[0].id as string;
    expect(list.json()[0].keys[0].credentialKind).toBe('oauth_token');

    opts.accessToken = 'at-renewed-5678';
    const start = await app.inject({
      method: 'POST',
      url: '/api/qwencloud/device/start',
      payload: { providerId },
      headers,
    });
    await wait(5200);
    const status = await app.inject({
      method: 'GET',
      url: `/api/qwencloud/device/${start.json().id}`,
      headers,
    });
    expect(status.json().status).toBe('complete');

    const instances = await knex('provider_instances').where({ type: 'qwencloud' });
    expect(instances).toHaveLength(1);
    const keys = await knex('api_keys').where({ provider_id: providerId });
    expect(keys).toHaveLength(1);
    expect(keys[0].key_hint).toBe('5678');
    expect(keys[0].expires_at).toBeTruthy();
    await app.close();
  });

  it('rejects creating or pasting qwencloud credentials outside the OAuth flow', async () => {
    const { app } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const create = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: { type: 'qwencloud', label: 'p', apiKey: { value: 'pasted-token' } },
      headers,
    });
    expect(create.statusCode).toBe(400);
    expect(create.json().error).toMatch(/Connect flow/);

    vi.stubGlobal('fetch', stubQwenCloudFetch());
    const start = await app.inject({
      method: 'POST',
      url: '/api/qwencloud/device/start',
      payload: { label: 'p' },
      headers,
    });
    await wait(5200);
    await app.inject({
      method: 'GET',
      url: `/api/qwencloud/device/${start.json().id}`,
      headers,
    });
    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${list.json()[0].id}`,
      payload: { apiKey: { value: 'pasted-token' } },
      headers,
    });
    expect(patch.statusCode).toBe(400);
    expect(patch.json().error).toMatch(/Reconnect/);
    await app.close();
  });

  it('backs off on slow_down instead of failing the login', async () => {
    const fetchMock = stubQwenCloudFetch({ deviceSlowDownOnce: true });
    vi.stubGlobal('fetch', fetchMock);
    const { app } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const start = await app.inject({
      method: 'POST',
      url: '/api/qwencloud/device/start',
      payload: {},
      headers,
    });
    const id = start.json().id as string;

    const immediate = await app.inject({
      method: 'GET',
      url: `/api/qwencloud/device/${id}`,
      headers,
    });
    expect(immediate.json().status).toBe('pending');

    await wait(5200);
    const slowed = await app.inject({ method: 'GET', url: `/api/qwencloud/device/${id}`, headers });
    expect(slowed.json().status).toBe('pending');

    const throttled = await app.inject({
      method: 'GET',
      url: `/api/qwencloud/device/${id}`,
      headers,
    });
    expect(throttled.json().status).toBe('pending');

    const tokenCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/cli/device/token'),
    );
    expect(tokenCalls).toHaveLength(1);
    await app.close();
  });

  it('allows renaming providers and editing qwencloud endpoints', async () => {
    const { app, knex } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    const id = randomUUID();
    const ts = new Date().toISOString();
    await knex('provider_instances').insert({
      id,
      type: 'qwencloud',
      label: 'Old label',
      enabled: true,
      config: JSON.stringify({
        authEndpoint: 'https://t.qwencloud.com',
        apiEndpoint: 'https://cli.qwencloud.com',
        csDataEndpoint: 'https://ap-southeast-1-cs-data.qwencloud.com',
        edition: 'auto',
      }),
      poll_interval_seconds: null,
      created_at: ts,
      updated_at: ts,
    });

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${id}`,
      payload: { label: 'New label', config: { apiEndpoint: 'https://cli.example.com' } },
      headers,
    });
    expect(patch.statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const provider = list.json()[0];
    expect(provider.label).toBe('New label');
    expect(provider.config.apiEndpoint).toBe('https://cli.example.com');
    expect(provider.config.authEndpoint).toBe('https://t.qwencloud.com');
    expect(provider.config.edition).toBe('auto');

    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${id}`,
      payload: { config: { apiEndpoint: 'not-a-url' } },
      headers,
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});

describe('qwencloud expiry handling', () => {
  it('skips polling known-expired credentials', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('should not fetch');
    });
    const { app, knex, poller } = await setupTest();
    const admin = await login(app);
    const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf };
    vi.stubGlobal('fetch', stubQwenCloudFetch());
    const start = await app.inject({
      method: 'POST',
      url: '/api/qwencloud/device/start',
      payload: { label: 'p' },
      headers,
    });
    await wait(5200);
    await app.inject({
      method: 'GET',
      url: `/api/qwencloud/device/${start.json().id}`,
      headers,
    });
    const list = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const providerId = list.json()[0].id as string;
    await knex('api_keys')
      .where({ provider_id: providerId })
      .update({ expires_at: '2000-01-01T00:00:00.000Z' });
    poller.stop();
    vi.stubGlobal('fetch', fetchMock);

    const refresh = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/refresh`,
      headers,
    });
    expect(refresh.statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();

    const after = await app.inject({ method: 'GET', url: '/api/providers', headers });
    const key = after.json()[0].keys[0];
    expect(key.lastStatus).toBe('error');
    expect(key.lastError).toMatch(/expired/);
    expect(key.expiresAt).toBe('2000-01-01T00:00:00.000Z');
    await app.close();
  });
});
