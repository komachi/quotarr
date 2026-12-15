import { afterEach, describe, expect, it, vi } from 'vitest';
import { openrouterProvider } from '../src/server/providers/openrouter/index.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const KEY_PAYLOAD = {
  data: {
    label: 'default',
    usage: 12.5,
    usage_daily: 0.5,
    usage_weekly: 3.25,
    usage_monthly: 7.75,
    limit: 20,
    limit_remaining: 12.25,
    limit_reset: 'monthly',
    is_free_tier: false,
    free_model_daily_requests: { limit: 50, remaining: 47, used: 3 },
    rate_limit: { requests: -1, interval: '10s' },
  },
};

const CREDITS_PAYLOAD = { data: { total_credits: 100, total_usage: 12.5 } };

function stubOpenRouterFetch(opts: { keyStatus?: number; creditsStatus?: number } = {}) {
  return vi.fn(async (url: URL | string, _init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/api/v1/key')) {
      return new Response(JSON.stringify(KEY_PAYLOAD), { status: opts.keyStatus ?? 200 });
    }
    if (u.endsWith('/api/v1/credits')) {
      return new Response(JSON.stringify(CREDITS_PAYLOAD), { status: opts.creditsStatus ?? 200 });
    }
    return new Response('not found', { status: 404 });
  });
}

const ctx = () => ({
  apiKey: 'sk-or-test',
  config: { baseUrl: 'https://openrouter.ai' },
  signal: AbortSignal.timeout(5000),
});

describe('openrouter adapter', () => {
  it('fetches key info and credits with a bearer token', async () => {
    const fetchMock = stubOpenRouterFetch();
    vi.stubGlobal('fetch', fetchMock);
    const result = await openrouterProvider.fetchQuotas(ctx());

    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toContain('https://openrouter.ai/api/v1/key');
    expect(urls).toContain('https://openrouter.ai/api/v1/credits');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-or-test');

    const credits = result.metrics.find((m) => m.id === 'credits');
    expect(credits).toMatchObject({ used: 12.5, limit: 100, remaining: 87.5, unit: 'usd' });

    const keyLimit = result.metrics.find((m) => m.id === 'key_limit');
    expect(keyLimit).toMatchObject({
      label: 'Key limit (monthly)',
      used: 7.75,
      limit: 20,
      remaining: 12.25,
      unit: 'usd',
    });
    expect(keyLimit?.resetsAt).toBeTruthy();

    const free = result.metrics.find((m) => m.id === 'free_daily');
    expect(free).toMatchObject({ used: 3, limit: 50, remaining: 47, unit: 'requests' });
    expect(result.raw).toMatchObject({ key: KEY_PAYLOAD, credits: CREDITS_PAYLOAD });
  });

  it('works with an inference key when credits returns 403', async () => {
    vi.stubGlobal('fetch', stubOpenRouterFetch({ creditsStatus: 403 }));
    const result = await openrouterProvider.fetchQuotas(ctx());
    expect(result.metrics.find((m) => m.id === 'credits')).toBeUndefined();
    expect(result.metrics.find((m) => m.id === 'key_limit')).toBeTruthy();
    expect((result.raw as { credits: unknown }).credits).toBeNull();
  });

  it('reports lifetime usage when the key has no limit', async () => {
    const payload = {
      data: { ...KEY_PAYLOAD.data, limit: null, limit_remaining: null, limit_reset: null },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL | string) => {
        if (String(url).endsWith('/api/v1/key')) {
          return new Response(JSON.stringify(payload), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: 'forbidden' } }), { status: 403 });
      }),
    );
    const result = await openrouterProvider.fetchQuotas(ctx());
    expect(result.metrics.find((m) => m.id === 'key_usage')).toMatchObject({
      used: 12.5,
      unit: 'usd',
    });
    expect(result.metrics.find((m) => m.id === 'key_limit')).toBeUndefined();
  });

  it('maps 401 to an auth error with the raw payload', async () => {
    vi.stubGlobal('fetch', stubOpenRouterFetch({ keyStatus: 401 }));
    await expect(openrouterProvider.fetchQuotas(ctx())).rejects.toMatchObject({
      statusCode: 401,
    });
  });
});
