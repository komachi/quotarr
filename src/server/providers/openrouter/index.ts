import { z } from 'zod';
import type { QuotaMetric } from '../../../shared/types.js';
import { ProviderError } from '../../errors.js';
import type { QuotaProvider } from '../types.js';

const configSchema = z.object({
  baseUrl: z.url().default('https://openrouter.ai'),
});

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nextUtcMidnight(): string {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

function nextWeekReset(): string {
  const d = new Date();
  const daysUntilMonday = (8 - d.getUTCDay()) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + daysUntilMonday);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function nextMonthReset(): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 1, 1);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function resetIso(reset: string): string | undefined {
  if (reset === 'daily') return nextUtcMidnight();
  if (reset === 'weekly') return nextWeekReset();
  if (reset === 'monthly') return nextMonthReset();
  return undefined;
}

function errorMessage(payload: unknown): string {
  if (isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string') {
    return `: ${payload.error.message}`;
  }
  return '';
}

async function fetchJson(
  url: URL,
  apiKey: string,
  signal: AbortSignal,
): Promise<{ status: number; payload: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal,
    });
  } catch (err) {
    throw new ProviderError(
      502,
      `Failed to reach OpenRouter API: ${err instanceof Error ? err.message : 'network error'}`,
    );
  }
  const text = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { nonJsonResponse: text.slice(0, 2000) };
  }
  return { status: res.status, payload };
}

function normalizeKey(data: Rec): QuotaMetric[] {
  const metrics: QuotaMetric[] = [];
  const usage = num(data.usage);
  const limit = data.limit === null ? undefined : num(data.limit);

  if (limit !== undefined) {
    const reset = typeof data.limit_reset === 'string' ? data.limit_reset : null;
    const windowUsage =
      reset === 'daily'
        ? num(data.usage_daily)
        : reset === 'weekly'
          ? num(data.usage_weekly)
          : reset === 'monthly'
            ? num(data.usage_monthly)
            : usage;
    const metric: QuotaMetric = {
      id: 'key_limit',
      label: reset ? `Key limit (${reset})` : 'Key limit',
      limit,
      unit: 'usd',
    };
    if (windowUsage !== undefined) metric.used = windowUsage;
    const remaining = num(data.limit_remaining);
    if (remaining !== undefined) metric.remaining = remaining;
    const resetsAt = reset ? resetIso(reset) : undefined;
    if (resetsAt) metric.resetsAt = resetsAt;
    metrics.push(metric);
  } else if (usage !== undefined) {
    metrics.push({ id: 'key_usage', label: 'Key usage', used: usage, unit: 'usd' });
  }

  const free = data.free_model_daily_requests;
  if (isRecord(free) && typeof free.limit === 'number' && free.limit > 0) {
    metrics.push({
      id: 'free_daily',
      label: 'Free models (daily)',
      used: num(free.used),
      limit: free.limit,
      remaining: num(free.remaining),
      unit: 'requests',
      windowSeconds: 86400,
      resetsAt: nextUtcMidnight(),
    });
  }

  return metrics;
}

export const openrouterProvider: QuotaProvider = {
  type: 'openrouter',
  displayName: 'OpenRouter',
  defaultConfig: { baseUrl: 'https://openrouter.ai' },

  validateConfig(input: unknown): Record<string, unknown> {
    return configSchema.parse(input ?? {}) as Record<string, unknown>;
  },

  async fetchQuotas({ apiKey, config, signal }) {
    const cfg = configSchema.parse(config ?? {});
    const base = cfg.baseUrl.replace(/\/+$/, '');

    const keyRes = await fetchJson(new URL('/api/v1/key', base), apiKey, signal);
    if (keyRes.status === 401 || keyRes.status === 403) {
      throw new ProviderError(
        401,
        `OpenRouter key check failed (HTTP ${keyRes.status})${errorMessage(keyRes.payload)}`,
        keyRes.payload,
      );
    }
    if (keyRes.status !== 200) {
      throw new ProviderError(
        502,
        `OpenRouter API returned HTTP ${keyRes.status}${errorMessage(keyRes.payload)}`,
        keyRes.payload,
      );
    }
    const keyData =
      isRecord(keyRes.payload) && isRecord(keyRes.payload.data) ? keyRes.payload.data : null;
    if (!keyData) {
      throw new ProviderError(502, 'Unrecognized OpenRouter key payload', keyRes.payload);
    }

    const metrics = normalizeKey(keyData);

    // Account credits require a management key; with a regular inference key this
    // returns 403, which is expected — treat it as optional enrichment.
    let creditsPayload: unknown = null;
    try {
      const creditsRes = await fetchJson(new URL('/api/v1/credits', base), apiKey, signal);
      if (
        creditsRes.status === 200 &&
        isRecord(creditsRes.payload) &&
        isRecord(creditsRes.payload.data)
      ) {
        const data = creditsRes.payload.data;
        const totalCredits = num(data.total_credits);
        const totalUsage = num(data.total_usage);
        if (totalCredits !== undefined && totalUsage !== undefined) {
          creditsPayload = creditsRes.payload;
          metrics.unshift({
            id: 'credits',
            label: 'Account credits',
            used: totalUsage,
            limit: totalCredits,
            remaining: Math.max(0, totalCredits - totalUsage),
            unit: 'usd',
          });
        }
      }
    } catch {
      // optional endpoint — ignore failures
    }

    if (metrics.length === 0) {
      throw new ProviderError(502, 'No quota metrics in OpenRouter response', keyRes.payload);
    }
    return { metrics, raw: { key: keyRes.payload, credits: creditsPayload } };
  },
};
