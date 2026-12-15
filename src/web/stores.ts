import { signal } from '@preact/signals';
import type { MetaResponse, ProviderWithKeys, UserPublic } from '../shared/types.js';
import { api } from './lib/api.js';

export const meta = signal<MetaResponse | null>(null);
export const session = signal<UserPublic | null | undefined>(undefined);
export const providers = signal<ProviderWithKeys[]>([]);
export const providersError = signal<string | null>(null);

export async function init(): Promise<void> {
  meta.value = await api<MetaResponse>('/meta');
  try {
    session.value = await api<UserPublic>('/auth/me');
  } catch {
    session.value = null;
  }
}

export async function loadProviders(): Promise<void> {
  try {
    providers.value = await api<ProviderWithKeys[]>('/providers');
    providersError.value = null;
  } catch (err) {
    providersError.value = err instanceof Error ? err.message : 'Failed to load providers';
  }
}

export async function logout(): Promise<void> {
  await api('/auth/logout', { method: 'POST' });
  session.value = null;
}
