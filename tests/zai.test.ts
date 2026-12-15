import { afterEach, describe, expect, it, vi } from 'vitest';
import { zaiProvider } from '../src/server/providers/zai/index.js';
import { normalizeZaiPayload } from '../src/server/providers/zai/normalize.js';
import { ZAI_FIXTURE } from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('z.ai payload normalization', () => {
  it('normalizes the real quota/limit payload (data.limits)', () => {
    const metrics = normalizeZaiPayload(ZAI_FIXTURE);
    const monthly = metrics.find((m) => m.id === 'window_monthly_calls');
    expect(monthly).toMatchObject({
      used: 3,
      limit: 1000,
      remaining: 997,
      percentage: 1,
      unit: 'calls',
      label: 'Web search + reader (monthly)',
      windowSeconds: 2592000,
    });
    expect(monthly?.resetsAt).toBeTruthy();

    const fiveHour = metrics.find((m) => m.id === 'window_5h_tokens');
    expect(fiveHour).toMatchObject({ percentage: 1, unit: 'tokens', windowSeconds: 18000 });
    expect(fiveHour?.used).toBeUndefined();
    expect(fiveHour?.limit).toBeUndefined();
    expect(fiveHour?.resetsAt).toBeTruthy();

    const weekly = metrics.find((m) => m.id === 'window_weekly_tokens');
    expect(weekly).toMatchObject({ percentage: 4, windowSeconds: 604800 });
  });

  it('maps credit items with usage=total / currentValue=used semantics', () => {
    const metrics = normalizeZaiPayload({
      code: 200,
      data: {
        limits: [
          {
            type: 'CREDIT_LIMIT',
            unit: 3,
            number: 5,
            usage: 12000,
            currentValue: 3000,
            remaining: 9000,
            percentage: 25,
            nextResetTime: Date.now() + 3600_000,
          },
        ],
      },
    });
    expect(metrics[0]).toMatchObject({
      id: 'window_5h_credits',
      used: 3000,
      limit: 12000,
      remaining: 9000,
      unit: 'credits',
    });
  });

  it('derives used from percentage when currentValue is absent', () => {
    const metrics = normalizeZaiPayload({
      code: 200,
      data: { limits: [{ type: 'CREDIT_LIMIT', unit: 6, usage: 60000, percentage: 25 }] },
    });
    expect(metrics[0]).toMatchObject({ used: 15000, limit: 60000, remaining: 45000 });
  });

  it('maps TIMES_LIMIT to tool calls', () => {
    const metrics = normalizeZaiPayload({
      code: 200,
      data: { limits: [{ type: 'TIMES_LIMIT', unit: 5, usage: 100, currentValue: 10 }] },
    });
    expect(metrics[0]).toMatchObject({ used: 10, limit: 100, unit: 'calls' });
  });

  it('falls back to the tolerant walker for older object shapes', () => {
    const metrics = normalizeZaiPayload({
      code: 200,
      msg: 'success',
      data: {
        planName: 'GLM Coding Pro',
        fiveHour: { used: 3000, total: 12000, resetTime: Date.now() + 3600_000 },
        weekly: { used: 20000, total: 60000, resetTime: Date.now() + 86400_000 },
      },
    });
    const fiveHour = metrics.find((m) => m.id === 'window_5h');
    const weekly = metrics.find((m) => m.id === 'window_weekly');
    expect(fiveHour).toMatchObject({ used: 3000, limit: 12000, remaining: 9000, unit: 'credits' });
    expect(fiveHour?.resetsAt).toBeTruthy();
    expect(weekly).toMatchObject({ used: 20000, limit: 60000, remaining: 40000 });
  });

  it('handles legacy prompt-based plans', () => {
    const metrics = normalizeZaiPayload({
      code: 0,
      data: {
        fiveHourPrompt: { usedPrompts: 10, totalPrompts: 80 },
        weeklyPrompt: { usedPrompts: 100, totalPrompts: 400 },
      },
    });
    expect(metrics.find((m) => m.id === 'window_5h')).toMatchObject({
      used: 10,
      limit: 80,
      unit: 'prompts',
    });
    expect(metrics.find((m) => m.id === 'window_weekly')).toMatchObject({ used: 100, limit: 400 });
  });

  it('handles nested plan objects and balance', () => {
    const metrics = normalizeZaiPayload({
      data: {
        codingPlan: {
          fiveHourQuota: { used: 5, total: 100, resetTime: 1800000000 },
          weeklyQuota: { used: 50, total: 1000 },
        },
        balance: 12.5,
      },
    });
    expect(metrics.find((m) => m.id === 'window_5h')).toBeTruthy();
    expect(metrics.find((m) => m.id === 'window_weekly')).toBeTruthy();
    expect(metrics.find((m) => m.id === 'balance')).toMatchObject({ remaining: 12.5, unit: 'usd' });
  });

  it('returns nothing for unrecognized payloads', () => {
    expect(normalizeZaiPayload({ hello: 'world' })).toEqual([]);
    expect(normalizeZaiPayload(null)).toEqual([]);
  });
});

describe('z.ai adapter fetch', () => {
  const ctx = (config: Record<string, unknown> = {}) => ({
    apiKey: 'sk-test',
    config: { baseUrl: 'https://api.z.ai', ...config },
    signal: AbortSignal.timeout(5000),
  });

  it('fetches usage with a bearer token and returns metrics + raw', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(ZAI_FIXTURE), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await zaiProvider.fetchQuotas(ctx());
    expect(result.metrics.length).toBeGreaterThanOrEqual(2);
    expect(result.raw).toEqual(ZAI_FIXTURE);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://api.z.ai/api/monitor/usage/quota/limit');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
  });

  it('maps HTTP 401 to an auth error and keeps the raw payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 1000, msg: 'auth failed' }), { status: 401 }),
      ),
    );
    await expect(zaiProvider.fetchQuotas(ctx())).rejects.toMatchObject({
      statusCode: 401,
      raw: { code: 1000 },
    });
  });

  it('surfaces business error codes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 1309, msg: 'plan expired' }), { status: 200 }),
      ),
    );
    await expect(zaiProvider.fetchQuotas(ctx())).rejects.toThrow(/1309/);
  });

  it('stores raw payload when the shape is unrecognized', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ weird: true }), { status: 200 })),
    );
    await expect(zaiProvider.fetchQuotas(ctx())).rejects.toMatchObject({
      statusCode: 502,
      raw: { weird: true },
    });
  });

  it('honors a custom usage path for CN or changed endpoints', async () => {
    const fetchMock = vi.fn(
      async (_url: URL | string, _init?: RequestInit) =>
        new Response(JSON.stringify(ZAI_FIXTURE), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await zaiProvider.fetchQuotas(
      ctx({ baseUrl: 'https://open.bigmodel.cn', usagePath: '/api/monitor/v2/usage' }),
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://open.bigmodel.cn/api/monitor/v2/usage',
    );
  });
});
