import type { QuotaMetric, QuotaUnit } from '../../../shared/types.js';

type Rec = Record<string, unknown>;

export const isRecord = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const USED_KEYS = [
  'used',
  'usedCredits',
  'usedQuota',
  'consumed',
  'consumedCredits',
  'usedPrompts',
  'usedTokens',
  'usedRequests',
];
const LIMIT_KEYS = [
  'limit',
  'total',
  'totalCredits',
  'totalQuota',
  'quota',
  'cap',
  'limitCredits',
  'totalPrompts',
  'totalTokens',
  'totalRequests',
  'max',
];
const RESET_KEYS = [
  'resetsAt',
  'resetAt',
  'resetTime',
  'nextResetTime',
  'nextFlushTime',
  'flushTime',
  'refreshTime',
];

function firstNumber(rec: Rec, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function toIsoReset(rec: Rec): string | undefined {
  for (const key of RESET_KEYS) {
    const value = rec[key];
    if (typeof value === 'number' && value > 0) {
      const ms = value > 1e12 ? value : value * 1000;
      const date = new Date(ms);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
    if (typeof value === 'string') {
      const time = Date.parse(value);
      if (!Number.isNaN(time)) return new Date(time).toISOString();
    }
  }
  return undefined;
}

function classifyWindow(
  path: string,
  rec: Rec,
): { id: string; label: string; windowSeconds?: number } {
  const hint = [
    path,
    typeof rec.name === 'string' ? rec.name : '',
    typeof rec.label === 'string' ? rec.label : '',
    typeof rec.type === 'string' ? rec.type : '',
    typeof rec.window === 'string' ? rec.window : '',
  ]
    .join(' ')
    .toLowerCase();
  if (/(5|five)[\s_-]*h|hour/.test(hint)) {
    return { id: 'window_5h', label: '5-hour window', windowSeconds: 18000 };
  }
  if (/week/.test(hint)) {
    return { id: 'window_weekly', label: 'Weekly window', windowSeconds: 604800 };
  }
  const id =
    path
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase() || 'quota';
  return { id, label: path.split('.').pop() ?? 'Quota' };
}

function guessUnit(path: string, rec: Rec): QuotaUnit {
  const hint = `${path} ${Object.keys(rec).join(' ')}`.toLowerCase();
  if (/token/.test(hint)) return 'tokens';
  if (/prompt/.test(hint)) return 'prompts';
  if (/request|call/.test(hint)) return 'requests';
  return 'credits';
}

export function unwrapZaiPayload(payload: unknown): unknown {
  if (isRecord(payload)) {
    if (isRecord(payload.data) || Array.isArray(payload.data)) return payload.data;
    if (isRecord(payload.result) || Array.isArray(payload.result)) return payload.result;
  }
  return payload;
}

/**
 * Structured mapper for the platform's usage-stats endpoint
 * `GET /api/monitor/usage/quota/limit`, which returns
 * `{ code: 200, data: { limits: [{ type, unit, number, usage, currentValue,
 *    remaining, percentage, nextResetTime, usageDetails }], level } }`.
 * `unit` encodes the window: 3 = hourly-based (5h), 6 = weekly, 5 = monthly;
 * `number` is the window length multiplier (e.g. 5 hours).
 * `type` encodes the metering unit: CREDIT_LIMIT, TOKENS_LIMIT, TIME_LIMIT, …
 * Semantics: `usage` = total quota, `currentValue` = consumed, `remaining` = left.
 * Token windows may report only `percentage` (no absolute counts).
 */
const UNIT_WINDOWS: Record<
  number,
  { id: string; label: string; baseSeconds: number; defaultNumber: number }
> = {
  3: { id: 'window_5h', label: '5-hour window', baseSeconds: 3600, defaultNumber: 5 },
  6: { id: 'window_weekly', label: 'Weekly window', baseSeconds: 604800, defaultNumber: 1 },
  5: { id: 'window_monthly', label: 'Monthly tool quota', baseSeconds: 2592000, defaultNumber: 1 },
};

function quotaUnitFromType(type: string): QuotaUnit {
  if (/CREDIT/i.test(type)) return 'credits';
  if (/TOKEN/i.test(type)) return 'tokens';
  if (/TIME|CALL/i.test(type)) return 'calls';
  if (/REQUEST/i.test(type)) return 'requests';
  if (/PROMPT/i.test(type)) return 'prompts';
  return 'credits';
}

function extractQuotaItems(root: unknown): Rec[] | null {
  if (Array.isArray(root)) return root.filter(isRecord);
  if (isRecord(root)) {
    for (const key of ['limits', 'quotas', 'items', 'list']) {
      const value = root[key];
      if (Array.isArray(value)) return value.filter(isRecord);
    }
  }
  return null;
}

function mapQuotaItem(item: Rec): QuotaMetric | null {
  const type = typeof item.type === 'string' ? item.type : '';
  const unitCode = typeof item.unit === 'number' ? item.unit : undefined;
  const total = typeof item.usage === 'number' ? item.usage : undefined;
  let used = typeof item.currentValue === 'number' ? item.currentValue : undefined;
  const remaining = typeof item.remaining === 'number' ? item.remaining : undefined;
  const percentage = typeof item.percentage === 'number' ? item.percentage : undefined;
  if (used === undefined && total !== undefined && percentage !== undefined) {
    used = Math.round((total * percentage) / 100);
  }
  if (used === undefined && total === undefined && percentage === undefined) return null;

  const window = unitCode !== undefined ? UNIT_WINDOWS[unitCode] : undefined;
  const unit = quotaUnitFromType(type);
  const id = window ? `${window.id}_${unit}` : `${type.toLowerCase() || 'quota'}_${unit}`;
  let label = window ? window.label : type || 'Quota';
  if (unitCode === 5) {
    // unit 5 is the monthly Web Search / Web Reader tool allowance on coding plans
    const details = Array.isArray(item.usageDetails) ? item.usageDetails : [];
    const codes = details
      .filter(isRecord)
      .map((d) => (typeof d.modelCode === 'string' ? d.modelCode : ''))
      .join(' ');
    label = /search|reader/i.test(codes) ? 'Web search + reader (monthly)' : 'Monthly tool quota';
  }

  const metric: QuotaMetric = { id, label, unit };
  if (used !== undefined) metric.used = used;
  if (total !== undefined) metric.limit = total;
  if (remaining !== undefined) metric.remaining = remaining;
  else if (used !== undefined && total !== undefined) {
    metric.remaining = Math.max(0, total - used);
  }
  if (percentage !== undefined) metric.percentage = percentage;
  const resetsAt = toIsoReset(item);
  if (resetsAt) metric.resetsAt = resetsAt;
  if (window) {
    const number =
      typeof item.number === 'number' && item.number > 0 ? item.number : window.defaultNumber;
    metric.windowSeconds = window.baseSeconds * number;
  }
  return metric;
}

/**
 * Normalizes the z.ai usage payload. Primary path: the structured quota/limit
 * items above. Fallback: a tolerant walk for used/limit pairs (older or changed
 * shapes). The raw payload is always stored alongside, so the mapping can be
 * corrected without losing history.
 */
export function normalizeZaiPayload(payload: unknown): QuotaMetric[] {
  const root = unwrapZaiPayload(payload);
  const metrics: QuotaMetric[] = [];
  const seen = new Set<string>();

  const items = extractQuotaItems(root);
  if (items) {
    for (const item of items) {
      const metric = mapQuotaItem(item);
      if (metric && !seen.has(metric.id)) {
        seen.add(metric.id);
        metrics.push(metric);
      }
    }
  }

  if (metrics.length === 0) {
    const visit = (node: unknown, path: string[]): void => {
      if (Array.isArray(node)) {
        node.forEach((item, index) => {
          visit(item, [...path, String(index)]);
        });
        return;
      }
      if (!isRecord(node)) return;

      const used = firstNumber(node, USED_KEYS);
      const limit = firstNumber(node, LIMIT_KEYS);
      if (used !== undefined && limit !== undefined && limit > 0) {
        const { id, label, windowSeconds } = classifyWindow(path.join('.'), node);
        if (!seen.has(id)) {
          seen.add(id);
          metrics.push({
            id,
            label,
            used,
            limit,
            remaining: Math.max(0, limit - used),
            unit: guessUnit(path.join('.'), node),
            resetsAt: toIsoReset(node),
            windowSeconds,
          });
        }
      }

      for (const [key, value] of Object.entries(node)) {
        if (isRecord(value) || Array.isArray(value)) visit(value, [...path, key]);
      }
    };
    visit(root, []);
  }

  if (isRecord(root)) {
    const balance = firstNumber(root, [
      'balance',
      'remainBalance',
      'availableBalance',
      'accountBalance',
    ]);
    if (balance !== undefined) {
      metrics.push({ id: 'balance', label: 'Account balance', remaining: balance, unit: 'usd' });
    }
  }

  return metrics;
}
