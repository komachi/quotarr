import type { QuotaMetric } from '../../shared/types.js';

export interface ProviderContext {
  apiKey: string;
  config: Record<string, unknown>;
  signal: AbortSignal;
  credentialId?: string;
  credentialVersion?: string;
}

export interface QuotaFetchResult {
  metrics: QuotaMetric[];
  raw: unknown;
}

export interface QuotaProvider {
  type: string;
  displayName: string;
  defaultConfig: Record<string, unknown>;
  validateConfig(input: unknown): Record<string, unknown>;
  fetchQuotas(ctx: ProviderContext): Promise<QuotaFetchResult>;
}
