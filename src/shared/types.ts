export const ROLES = ['viewer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export type AuthMode = 'local' | 'oidc';
export type CredentialKind = 'api_key' | 'oauth_token';
export type KeyStatus = 'ok' | 'error' | 'unknown';
export type QuotaUnit = 'credits' | 'prompts' | 'requests' | 'calls' | 'tokens' | 'usd';

export interface QuotaMetric {
  id: string;
  label: string;
  used?: number;
  limit?: number;
  remaining?: number;
  percentage?: number;
  unit: QuotaUnit;
  resetsAt?: string;
  windowSeconds?: number;
}

export interface UserPublic {
  id: string;
  username: string;
  role: Role;
  source: 'local' | 'oidc';
  email: string | null;
  displayName: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface ApiKeyPublic {
  id: string;
  providerId: string;
  credentialKind: CredentialKind;
  keyHint: string | null;
  expiresAt: string | null;
  lastStatus: KeyStatus;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export interface SnapshotPublic {
  id: string;
  fetchedAt: string;
  status: 'ok' | 'error';
  metrics: QuotaMetric[];
  error: string | null;
}

export interface ProviderWithKeys {
  id: string;
  type: string;
  label: string;
  enabled: boolean;
  config: Record<string, unknown>;
  pollIntervalSeconds: number | null;
  createdAt: string;
  updatedAt: string;
  keys: (ApiKeyPublic & { latest: SnapshotPublic | null; lastSuccess: SnapshotPublic | null })[];
}

export interface ProviderTypeInfo {
  type: string;
  displayName: string;
  defaultConfig: Record<string, unknown>;
}

export interface MetaResponse {
  version: string;
  authMode: AuthMode;
  providerTypes: ProviderTypeInfo[];
  csrfToken: string;
  refreshCooldownSeconds: number;
}
