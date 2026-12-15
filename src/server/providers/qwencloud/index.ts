import { z } from 'zod';
import type { QuotaMetric } from '../../../shared/types.js';
import { ProviderError } from '../../errors.js';
import type { QuotaProvider } from '../types.js';
import {
  CsDataAuthError,
  csDataCall,
  DEFAULT_ENDPOINTS,
  flatGatewayCall,
  getCliAccessToken,
  invalidateDerivedToken,
} from './gateway.js';

const configSchema = z.object({
  authEndpoint: z.url().default(DEFAULT_ENDPOINTS.authEndpoint),
  apiEndpoint: z.url().default(DEFAULT_ENDPOINTS.apiEndpoint),
  csDataEndpoint: z.url().default(DEFAULT_ENDPOINTS.csDataEndpoint),
  edition: z.enum(['auto', 'individual', 'team']).default('auto'),
});

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

const API_PREFIX = 'zeldaHttp.apikeyMgr.';
const SUBSCRIPTION_API = `${API_PREFIX}/tokenplan/personal/api/v2/subscription`;
const USAGE_API = `${API_PREFIX}/tokenplan/personal/api/v2/usage`;
const QUOTA_CONFIG_API = `${API_PREFIX}/tokenplan/personal/api/v2/quota-config`;
const SOLO_COMMODITY_CODE = 'sfm_tokenplansolo_public_intl';
const TEAM_COMMODITY_CODE = 'sfm_tokenplanteams_dp_intl';
const TEAM_NOT_AUTHORISED = 'BailianGateway.Team.NotAuthorised';
const BSS_PRODUCT = 'BssOpenAPI-V3';

interface ParsedCredential {
  accessToken: string;
  expiresAt: string | null;
}

/** OAuth credentials are stored as a JSON envelope; pasted tokens are plain strings. */
export function parseQwenCloudCredential(raw: string): ParsedCredential {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && typeof parsed.access_token === 'string') {
      return {
        accessToken: parsed.access_token,
        expiresAt: typeof parsed.expires_at === 'string' ? parsed.expires_at : null,
      };
    }
  } catch {
    // plain token string
  }
  return { accessToken: raw, expiresAt: null };
}

function epochToIso(value: unknown): string | undefined {
  if (typeof value === 'number' && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === 'string') {
    const time = Date.parse(value);
    if (!Number.isNaN(time)) return new Date(time).toISOString();
  }
  return undefined;
}

function ratioToPercentage(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    return undefined;
  }
  return Math.round(value * 10000) / 100;
}

function decimal(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function usageMetrics(usage: Rec): QuotaMetric[] {
  const metrics: QuotaMetric[] = [];
  const weekly = ratioToPercentage(usage.per1WeekPercentage);
  if (weekly !== undefined) {
    metrics.push({
      id: 'window_weekly_credits',
      label: 'Weekly window',
      percentage: weekly,
      unit: 'credits',
      windowSeconds: 604800,
      resetsAt: epochToIso(usage.per1WeekResetTime),
    });
  }
  const monthly = ratioToPercentage(usage.per1MonthPercentage);
  if (monthly !== undefined) {
    metrics.push({
      id: 'window_monthly_credits',
      label: 'Subscription month',
      percentage: monthly,
      unit: 'credits',
      resetsAt: epochToIso(usage.per1MonthResetTime),
    });
  }
  return metrics;
}

/** BSS action result: {Success, Code:'Success', Data:{…}} (Data may be absent). */
function teamData(result: Rec): Rec | null {
  if (result.Success === false) return null;
  if (result.Code !== undefined && result.Code !== 'Success' && result.Code !== '200') return null;
  return isRecord(result.Data) ? result.Data : result;
}

function creditsEquity(group: Rec): Rec | null {
  if (!Array.isArray(group.EquityList)) return null;
  for (const entry of group.EquityList) {
    if (
      isRecord(entry) &&
      (entry.EquityType === 'CREDITS' ||
        (entry.EquityType === undefined && entry.EquityCode === 'CREDITS'))
    ) {
      return entry;
    }
  }
  return null;
}

function teamMetrics(seat: Rec | null, summary: Rec | null): QuotaMetric[] {
  const metrics: QuotaMetric[] = [];
  const byType = new Map<string, QuotaMetric>();

  if (seat && Array.isArray(seat.SubscriptionGroupList)) {
    for (const entry of seat.SubscriptionGroupList) {
      if (!isRecord(entry)) continue;
      const specType = typeof entry.SpecType === 'string' ? entry.SpecType : 'unknown';
      const equity = creditsEquity(entry);
      if (!equity) continue;
      const total = decimal(equity.TotalValue);
      const remaining = decimal(equity.SurplusValue);
      if (total === undefined || remaining === undefined || remaining > total || total <= 0) {
        continue;
      }
      const resetsAt = epochToIso(entry.NextCycleFlushTime);
      const existing = byType.get(specType);
      if (existing && existing.resetsAt === resetsAt) {
        existing.limit = (existing.limit ?? 0) + total;
        existing.remaining = (existing.remaining ?? 0) + remaining;
        existing.used = (existing.limit ?? 0) - (existing.remaining ?? 0);
        continue;
      }
      const metric: QuotaMetric = {
        id: `team_${specType.toLowerCase()}`,
        label: `Team ${specType} seats`,
        used: total - remaining,
        limit: total,
        remaining,
        unit: 'credits',
        resetsAt,
      };
      byType.set(specType, metric);
      metrics.push(metric);
    }
  }

  if (summary) {
    const total = decimal(summary.TotalValue);
    const remaining = decimal(summary.TotalSurplusValue);
    if (total !== undefined && remaining !== undefined && remaining <= total && total > 0) {
      metrics.unshift({
        id: 'team_total',
        label: 'Team credits (all seats)',
        used: total - remaining,
        limit: total,
        remaining,
        unit: 'credits',
        resetsAt: metrics.find((m) => m.resetsAt)?.resetsAt,
      });
    }
  }

  return metrics;
}

const editionCache = new Map<string, 'individual' | 'team'>();

export const qwencloudProvider: QuotaProvider = {
  type: 'qwencloud',
  displayName: 'QwenCloud (Token Plan)',
  defaultConfig: { ...DEFAULT_ENDPOINTS, edition: 'auto' },

  validateConfig(input: unknown): Record<string, unknown> {
    return configSchema.parse(input ?? {}) as Record<string, unknown>;
  },

  async fetchQuotas({ apiKey, config, signal, credentialId, credentialVersion }) {
    const cfg = configSchema.parse(config ?? {});
    const credential = parseQwenCloudCredential(apiKey);
    if (credential.expiresAt && Date.parse(credential.expiresAt) <= Date.now()) {
      throw new ProviderError(401, 'QwenCloud token expired — reconnect the provider');
    }

    const id = credentialId ?? 'anonymous';
    const version = credentialVersion ?? credential.accessToken.slice(-8);

    const cliToken = () =>
      getCliAccessToken({
        credentialId: id,
        credentialVersion: version,
        accessToken: credential.accessToken,
        apiEndpoint: cfg.apiEndpoint,
        signal,
      });

    const callCsData = async (api: string, data: Record<string, unknown>): Promise<Rec | null> =>
      csDataCall(cfg.csDataEndpoint, await cliToken(), api, data, signal);

    const callWithReauth = async (
      api: string,
      data: Record<string, unknown>,
    ): Promise<Rec | null> => {
      try {
        return await callCsData(api, data);
      } catch (err) {
        if (err instanceof CsDataAuthError) {
          invalidateDerivedToken(id);
          return await callCsData(api, data);
        }
        throw err;
      }
    };

    const fetchTeam = async (): Promise<{ metrics: QuotaMetric[]; raw: unknown } | null> => {
      const seatResult = await flatGatewayCall(
        cfg.apiEndpoint,
        credential.accessToken,
        BSS_PRODUCT,
        'GetSeatSubscriptionSummary',
        {
          params: { productCode: TEAM_COMMODITY_CODE },
          signal,
        },
      );
      const seat = teamData(seatResult);
      let summary: Rec | null = null;
      try {
        const summaryResult = await flatGatewayCall(
          cfg.apiEndpoint,
          credential.accessToken,
          BSS_PRODUCT,
          'GetSubscriptionSummary',
          {
            params: { productCode: TEAM_COMMODITY_CODE },
            signal,
          },
        );
        summary = teamData(summaryResult);
      } catch {
        // optional aggregate enrichment
      }
      const metrics = teamMetrics(seat, summary);
      if (metrics.length === 0) {
        // No seats / no credits issued: this account has no active Team subscription
        return null;
      }
      return {
        metrics,
        raw: { edition: 'team', seatSummary: seatResult, subscriptionSummary: summary },
      };
    };

    const fetchIndividual = async (): Promise<{ metrics: QuotaMetric[]; raw: unknown } | null> => {
      const subscription = await callWithReauth(SUBSCRIPTION_API, {
        commodityCode: SOLO_COMMODITY_CODE,
      });
      if (subscription === null) {
        // SUCCESS with no data: this account has no Individual subscription
        return null;
      }
      if (subscription.status !== 'VALID') {
        throw new ProviderError(
          502,
          `QwenCloud Token Plan subscription is not active (status: ${String(subscription.status ?? 'unknown')})`,
          { subscription },
        );
      }
      const usage = (await callWithReauth(USAGE_API, {})) ?? {};
      const metrics = usageMetrics(usage);
      let quotaConfig: Rec | null = null;
      try {
        quotaConfig = await callWithReauth(QUOTA_CONFIG_API, {});
      } catch {
        // optional enrichment — caps are informational only
      }
      if (metrics.length === 0) {
        throw new ProviderError(502, 'No usage windows in QwenCloud response', {
          subscription,
          usage,
        });
      }
      return { metrics, raw: { edition: 'individual', subscription, usage, quotaConfig } };
    };

    const configured = cfg.edition;
    const detected = configured === 'auto' ? editionCache.get(id) : undefined;
    const edition = configured !== 'auto' ? configured : (detected ?? 'individual');

    const noSubscription = (scope: string) =>
      new ProviderError(
        404,
        `No active ${scope} Token Plan subscription found on this QwenCloud account`,
      );

    if (edition === 'team') {
      const result = await fetchTeam();
      if (!result) throw noSubscription('Team');
      return result;
    }

    try {
      const result = await fetchIndividual();
      if (result === null) {
        if (configured === 'individual') throw noSubscription('Individual');
        const team = await fetchTeam();
        if (team) {
          editionCache.set(id, 'team');
          return team;
        }
        throw noSubscription('Individual or Team');
      }
      if (configured === 'auto') editionCache.set(id, 'individual');
      return result;
    } catch (err) {
      if (err instanceof ProviderError && err.code === TEAM_NOT_AUTHORISED) {
        if (configured === 'individual') {
          throw new ProviderError(
            502,
            'This QwenCloud account uses Token Plan Team edition — set edition to "team" or "auto"',
            err.raw,
          );
        }
        const team = await fetchTeam();
        if (team) {
          editionCache.set(id, 'team');
          return team;
        }
        throw noSubscription('Individual or Team');
      }
      throw err;
    }
  },
};
