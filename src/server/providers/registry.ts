import type { ProviderTypeInfo } from '../../shared/types.js';
import { AppError } from '../errors.js';
import { openrouterProvider } from './openrouter/index.js';
import { qwencloudProvider } from './qwencloud/index.js';
import type { QuotaProvider } from './types.js';
import { zaiProvider } from './zai/index.js';

const providers = new Map<string, QuotaProvider>();

export function registerProvider(provider: QuotaProvider): void {
  providers.set(provider.type, provider);
}

export function getProvider(type: string): QuotaProvider {
  const provider = providers.get(type);
  if (!provider) throw new AppError(400, `Unknown provider type: ${type}`);
  return provider;
}

export function listProviderTypes(): ProviderTypeInfo[] {
  return [...providers.values()].map(({ type, displayName, defaultConfig }) => ({
    type,
    displayName,
    defaultConfig,
  }));
}

registerProvider(zaiProvider);
registerProvider(openrouterProvider);
registerProvider(qwencloudProvider);
