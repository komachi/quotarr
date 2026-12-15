import { z } from 'zod';
import { ProviderError } from '../../errors.js';
import type { QuotaProvider } from '../types.js';
import { isRecord, normalizeZaiPayload } from './normalize.js';

const configSchema = z.object({
  baseUrl: z.url().default('https://api.z.ai'),
  usagePath: z.string().default('/api/monitor/usage/quota/limit'),
});

const SUCCESS_CODES = new Set([0, 200]);

export const zaiProvider: QuotaProvider = {
  type: 'zai',
  displayName: 'z.ai (GLM Coding Plan)',
  defaultConfig: { baseUrl: 'https://api.z.ai', usagePath: '/api/monitor/usage/quota/limit' },

  validateConfig(input: unknown): Record<string, unknown> {
    return configSchema.parse(input ?? {}) as Record<string, unknown>;
  },

  async fetchQuotas({ apiKey, config, signal }) {
    const cfg = configSchema.parse(config ?? {});
    const url = new URL(cfg.usagePath, cfg.baseUrl);

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal,
      });
    } catch (err) {
      throw new ProviderError(
        502,
        `Failed to reach z.ai API: ${err instanceof Error ? err.message : 'network error'}`,
      );
    }

    const text = await res.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { nonJsonResponse: text.slice(0, 2000) };
    }

    if (!res.ok) {
      throw new ProviderError(
        res.status === 401 || res.status === 403 ? 401 : 502,
        `z.ai API returned HTTP ${res.status}`,
        payload,
      );
    }

    if (
      isRecord(payload) &&
      payload.code !== undefined &&
      !SUCCESS_CODES.has(Number(payload.code))
    ) {
      const msg = typeof payload.msg === 'string' ? payload.msg : 'unknown error';
      throw new ProviderError(502, `z.ai API error ${String(payload.code)}: ${msg}`, payload);
    }

    const metrics = normalizeZaiPayload(payload);
    if (metrics.length === 0) {
      throw new ProviderError(
        502,
        'Unrecognized z.ai usage payload; raw response stored for inspection',
        payload,
      );
    }
    return { metrics, raw: payload };
  },
};
