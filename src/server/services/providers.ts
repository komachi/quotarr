import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type {
  ApiKeyPublic,
  CredentialKind,
  ProviderWithKeys,
  QuotaMetric,
  SnapshotPublic,
} from '../../shared/types.js';
import { nowIso, readJson, writeJson } from '../db/json.js';
import { AppError } from '../errors.js';
import { encryptSecret, keyHint } from '../keys/crypto.js';
import { getProvider } from '../providers/registry.js';

interface InstanceRow {
  id: string;
  type: string;
  label: string;
  enabled: number | boolean;
  config: unknown;
  poll_interval_seconds: number | null;
  created_at: string;
  updated_at: string;
}

interface KeyRow {
  id: string;
  provider_id: string;
  credential_kind: 'api_key' | 'oauth_token';
  encrypted_value: string | null;
  key_hint: string | null;
  expires_at: string | null;
  last_checked_at: string | null;
  last_status: 'ok' | 'error' | 'unknown';
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface SnapshotRow {
  id: string;
  provider_id: string;
  api_key_id: string;
  fetched_at: string;
  status: 'ok' | 'error';
  metrics: unknown;
  raw: unknown;
  error: string | null;
}

export function rowToKeyPublic(row: KeyRow): ApiKeyPublic {
  return {
    id: row.id,
    providerId: row.provider_id,
    credentialKind: row.credential_kind ?? 'api_key',
    keyHint: row.key_hint,
    expiresAt: row.expires_at ?? null,
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastCheckedAt: row.last_checked_at,
  };
}

export function rowToSnapshotPublic(row: SnapshotRow): SnapshotPublic {
  return {
    id: row.id,
    fetchedAt: row.fetched_at,
    status: row.status,
    metrics: readJson<QuotaMetric[]>(row.metrics) ?? [],
    error: row.error,
  };
}

export async function listProvidersWithQuotas(knex: Knex): Promise<ProviderWithKeys[]> {
  const instances: InstanceRow[] = await knex('provider_instances').orderBy('created_at');
  const result: ProviderWithKeys[] = [];
  for (const instance of instances) {
    const keys: KeyRow[] = await knex('api_keys')
      .where({ provider_id: instance.id })
      .orderBy('created_at');
    const keysWithLatest: ProviderWithKeys['keys'] = [];
    for (const key of keys) {
      const snapshot: SnapshotRow | undefined = await knex('quota_snapshots')
        .where({ api_key_id: key.id })
        .orderBy('fetched_at', 'desc')
        .first();
      const success: SnapshotRow | undefined = await knex('quota_snapshots')
        .where({ api_key_id: key.id, status: 'ok' })
        .orderBy('fetched_at', 'desc')
        .first();
      keysWithLatest.push({
        ...rowToKeyPublic(key),
        latest: snapshot ? rowToSnapshotPublic(snapshot) : null,
        lastSuccess: success ? rowToSnapshotPublic(success) : null,
      });
    }
    result.push({
      id: instance.id,
      type: instance.type,
      label: instance.label,
      enabled: Boolean(instance.enabled),
      config: readJson<Record<string, unknown>>(instance.config) ?? {},
      pollIntervalSeconds: instance.poll_interval_seconds,
      createdAt: instance.created_at,
      updatedAt: instance.updated_at,
      keys: keysWithLatest,
    });
  }
  return result;
}

export async function createProvider(
  knex: Knex,
  input: { type: string; label: string; config?: Record<string, unknown> },
): Promise<ProviderWithKeys> {
  const provider = getProvider(input.type);
  const config = provider.validateConfig(input.config ?? provider.defaultConfig);
  const id = randomUUID();
  const ts = nowIso();
  await knex('provider_instances').insert({
    id,
    type: input.type,
    label: input.label,
    enabled: true,
    config: writeJson(config),
    poll_interval_seconds: null,
    created_at: ts,
    updated_at: ts,
  });
  const list = await listProvidersWithQuotas(knex);
  const created = list.find((p) => p.id === id);
  if (!created) throw new AppError(500, 'Failed to create provider');
  return created;
}

async function getInstance(knex: Knex, id: string): Promise<InstanceRow> {
  const row = await knex('provider_instances').where({ id }).first();
  if (!row) throw new AppError(404, 'Provider not found');
  return row;
}

export async function updateProvider(
  knex: Knex,
  id: string,
  patch: {
    label?: string;
    enabled?: boolean;
    config?: Record<string, unknown>;
    pollIntervalSeconds?: number | null;
  },
): Promise<void> {
  const instance = await getInstance(knex, id);
  const update: Record<string, unknown> = { updated_at: nowIso() };
  if (patch.label !== undefined) update.label = patch.label;
  if (patch.enabled !== undefined) update.enabled = patch.enabled;
  if (patch.pollIntervalSeconds !== undefined) {
    update.poll_interval_seconds = patch.pollIntervalSeconds;
  }
  if (patch.config !== undefined) {
    const provider = getProvider(instance.type);
    const merged = {
      ...(readJson<Record<string, unknown>>(instance.config) ?? {}),
      ...patch.config,
    };
    update.config = writeJson(provider.validateConfig(merged));
  }
  await knex('provider_instances').where({ id }).update(update);
}

export async function deleteProvider(knex: Knex, id: string): Promise<void> {
  await getInstance(knex, id);
  await knex('provider_instances').where({ id }).delete();
}

export async function createKey(
  knex: Knex,
  providerId: string,
  input: {
    value: string;
    credentialKind?: CredentialKind;
    expiresAt?: string | null;
    hint?: string;
  },
  encryptionKey: Buffer,
): Promise<ApiKeyPublic> {
  await getInstance(knex, providerId);
  if (!input.value) throw new AppError(400, 'A credential value is required');
  const id = randomUUID();
  const ts = nowIso();
  await knex('api_keys').insert({
    id,
    provider_id: providerId,
    credential_kind: input.credentialKind ?? 'api_key',
    encrypted_value: encryptSecret(input.value, encryptionKey),
    key_hint: input.hint ?? keyHint(input.value),
    expires_at: input.expiresAt ?? null,
    last_checked_at: null,
    last_status: 'unknown',
    last_error: null,
    created_at: ts,
    updated_at: ts,
  });
  const row = await knex('api_keys').where({ id }).first();
  return rowToKeyPublic(row);
}

export async function replaceProviderKey(
  knex: Knex,
  providerId: string,
  value: string,
  encryptionKey: Buffer,
  opts: { credentialKind?: CredentialKind; expiresAt?: string | null; hint?: string } = {},
): Promise<void> {
  await getInstance(knex, providerId);
  const row: KeyRow | undefined = await knex('api_keys')
    .where({ provider_id: providerId })
    .orderBy('created_at')
    .first();
  if (!row) {
    throw new AppError(400, 'This provider has no credential to replace');
  }
  const update: Record<string, unknown> = {
    encrypted_value: encryptSecret(value, encryptionKey),
    key_hint: opts.hint ?? keyHint(value),
    expires_at: opts.expiresAt !== undefined ? opts.expiresAt : null,
    updated_at: nowIso(),
  };
  if (opts.credentialKind) update.credential_kind = opts.credentialKind;
  await knex('api_keys').where({ id: row.id }).update(update);
}

export async function getHistory(
  knex: Knex,
  providerId: string,
  keyId: string | null,
  limit: number,
): Promise<SnapshotPublic[]> {
  await getInstance(knex, providerId);
  let query = knex('quota_snapshots').where({ provider_id: providerId });
  if (keyId) query = query.andWhere({ api_key_id: keyId });
  const rows: SnapshotRow[] = await query.orderBy('fetched_at', 'desc').limit(limit);
  return rows.map(rowToSnapshotPublic);
}
