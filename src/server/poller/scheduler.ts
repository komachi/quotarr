import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { QuotaMetric } from '../../shared/types.js';
import type { AppConfig } from '../config.js';
import { nowIso, readJson, writeJson } from '../db/json.js';
import { AppError, ProviderError } from '../errors.js';
import { type ApiKeyRow, resolveApiKey } from '../keys/resolver.js';
import { getProvider } from '../providers/registry.js';
import { pruneExpiredSessions } from './retention.js';

interface InstanceRow {
  id: string;
  type: string;
  label: string;
  enabled: number | boolean;
  config: unknown;
  poll_interval_seconds: number | null;
}

export class Poller {
  private timers = new Map<string, NodeJS.Timeout>();
  private retentionTimer: NodeJS.Timeout | null = null;
  private backoff = new Map<string, { failures: number; nextAllowed: number }>();
  private active = 0;
  private readonly maxConcurrent = 3;
  private waiters: (() => void)[] = [];
  private stopped = false;

  constructor(
    private knex: Knex,
    private config: AppConfig,
    private env: NodeJS.ProcessEnv = process.env,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.scheduleAll();
    this.retentionTimer = setInterval(() => void this.prune(), 24 * 3600_000);
    this.retentionTimer.unref();
    void this.prune();
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
    if (this.retentionTimer) clearInterval(this.retentionTimer);
    this.retentionTimer = null;
  }

  async reschedule(): Promise<void> {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
    this.backoff.clear();
    await this.scheduleAll();
  }

  private async scheduleAll(): Promise<void> {
    const instances: InstanceRow[] = await this.knex('provider_instances').where({ enabled: true });
    for (const instance of instances) {
      const intervalSeconds = instance.poll_interval_seconds ?? this.config.pollIntervalSeconds;
      const timer = setInterval(() => void this.pollInstance(instance.id), intervalSeconds * 1000);
      timer.unref();
      this.timers.set(instance.id, timer);
      const initial = setTimeout(() => void this.pollInstance(instance.id), Math.random() * 5000);
      initial.unref();
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active--;
  }

  async pollInstance(instanceId: string): Promise<void> {
    if (this.stopped) return;
    const instance: InstanceRow | undefined = await this.knex('provider_instances')
      .where({ id: instanceId })
      .first();
    if (!instance?.enabled) return;
    const keys: ApiKeyRow[] = await this.knex('api_keys').where({ provider_id: instanceId });
    for (const key of keys) {
      await this.acquire();
      try {
        await this.pollKey(instance, key, false);
      } finally {
        this.release();
      }
    }
  }

  async refreshInstance(instanceId: string): Promise<void> {
    const instance: InstanceRow | undefined = await this.knex('provider_instances')
      .where({ id: instanceId })
      .first();
    if (!instance) throw new AppError(404, 'Provider not found');
    const keys: ApiKeyRow[] = await this.knex('api_keys').where({ provider_id: instanceId });
    for (const key of keys) {
      this.backoff.delete(key.id);
      await this.acquire();
      try {
        await this.pollKey(instance, key, true);
      } finally {
        this.release();
      }
    }
  }

  private async pollKey(instance: InstanceRow, key: ApiKeyRow, force: boolean): Promise<void> {
    const backoff = this.backoff.get(key.id);
    if (!force && backoff && backoff.nextAllowed > Date.now()) return;

    const fetchedAt = nowIso();
    let status: 'ok' | 'error';
    let metrics: QuotaMetric[] | null = null;
    let raw: unknown = null;
    let errorMessage: string | null = null;

    try {
      if (key.expires_at && Date.parse(key.expires_at) <= Date.now()) {
        throw new AppError(401, 'Credential expired — reconnect or replace it');
      }
      const secret = resolveApiKey(key, this.env, this.config.encryptionKey);
      const provider = getProvider(instance.type);
      const result = await provider.fetchQuotas({
        apiKey: secret,
        config: readJson<Record<string, unknown>>(instance.config) ?? {},
        signal: AbortSignal.timeout(30_000),
        credentialId: key.id,
        credentialVersion: key.updated_at,
      });
      status = 'ok';
      metrics = result.metrics;
      raw = result.raw;
      this.backoff.delete(key.id);
    } catch (err) {
      status = 'error';
      errorMessage = err instanceof Error ? err.message : String(err);
      raw = err instanceof ProviderError ? (err.raw ?? null) : null;
      const failures = (backoff?.failures ?? 0) + 1;
      this.backoff.set(key.id, {
        failures,
        nextAllowed: Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** (failures - 1)),
      });
    }

    // Store only the latest success, plus the latest error if it came after it
    if (status === 'ok') {
      await this.knex('quota_snapshots').where({ api_key_id: key.id }).delete();
    } else {
      await this.knex('quota_snapshots').where({ api_key_id: key.id, status: 'error' }).delete();
    }
    await this.knex('quota_snapshots').insert({
      id: randomUUID(),
      provider_id: instance.id,
      api_key_id: key.id,
      fetched_at: fetchedAt,
      status,
      metrics: writeJson(metrics),
      raw: writeJson(raw),
      error: errorMessage,
    });
    await this.knex('api_keys').where({ id: key.id }).update({
      last_checked_at: fetchedAt,
      last_status: status,
      last_error: errorMessage,
      updated_at: fetchedAt,
    });
  }

  private async prune(): Promise<void> {
    try {
      await pruneExpiredSessions(this.knex);
    } catch (err) {
      console.error('[quotarr] retention prune failed:', err);
    }
  }
}
