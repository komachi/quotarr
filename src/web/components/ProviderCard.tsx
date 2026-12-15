import { useState } from 'preact/hooks';
import type { ProviderWithKeys } from '../../shared/types.js';
import { api, errorMessage } from '../lib/api.js';
import { loadProviders } from '../stores.js';
import { QuotaBar } from './QuotaBar.js';

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return 'unknown time';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function newest(values: (string | undefined | null)[]): string | undefined {
  return values
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop();
}

export function ProviderCard({
  provider,
  now,
  cooldownSeconds,
}: {
  provider: ProviderWithKeys;
  now: number;
  cooldownSeconds: number;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latestAttempt = newest(provider.keys.map((k) => k.latest?.fetchedAt));
  const latestGood = newest(
    provider.keys.map(
      (k) => k.lastSuccess?.fetchedAt ?? (k.latest?.status === 'ok' ? k.latest.fetchedAt : null),
    ),
  );
  const cooldownMs = latestAttempt
    ? Math.max(0, cooldownSeconds * 1000 - (now - Date.parse(latestAttempt)))
    : 0;
  const cooldownSecs = Math.ceil(cooldownMs / 1000);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      await api(`/providers/${provider.id}/refresh`, { method: 'POST' });
      await loadProviders();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="card provider">
      <div class="provider-head">
        <div>
          <h3>{provider.label}</h3>
          <span class="badge">{provider.type}</span>
          {!provider.enabled && <span class="badge warn">disabled</span>}
        </div>
        <button
          type="button"
          class="btn small"
          onClick={() => void refresh()}
          disabled={busy || cooldownMs > 0}
          title={
            cooldownMs > 0
              ? `Quota was refreshed recently — available in ${cooldownSecs}s`
              : 'Fetch fresh quota now'
          }
        >
          {busy ? 'Refreshing…' : cooldownMs > 0 ? `Refresh (${cooldownSecs}s)` : 'Refresh'}
        </button>
      </div>
      {error && <div class="alert error">{error}</div>}
      {provider.keys.length === 0 && <p class="muted">No API keys configured.</p>}
      {provider.keys.map((key) => {
        const data = key.lastSuccess ?? (key.latest?.status === 'ok' ? key.latest : null);
        const latestError = key.latest?.status === 'error' ? key.latest : null;
        return (
          <div class="key-block" key={key.id}>
            <div class="key-head">
              <span class="muted mono">{key.keyHint ? `••••${key.keyHint}` : 'stored'}</span>
              {key.expiresAt &&
                (Date.parse(key.expiresAt) <= Date.now() ? (
                  <span class="badge danger">token expired</span>
                ) : (
                  <span class="muted small">
                    expires {new Date(key.expiresAt).toLocaleDateString()}
                  </span>
                ))}
              <span class={`status ${key.lastStatus}`}>{key.lastStatus}</span>
            </div>
            {data && (
              <div class="metrics">
                {data.metrics.map((metric) => (
                  <QuotaBar key={metric.id} metric={metric} />
                ))}
              </div>
            )}
            {latestError && (
              <div class="alert error small">
                {latestError.error ?? 'Last check failed'}{' '}
                <span class="muted">({timeAgo(latestError.fetchedAt)})</span>
                {data && <span class="muted"> — showing last successful check</span>}
              </div>
            )}
            {!data && !latestError && (
              <p class="muted small">
                {key.lastStatus === 'error' && key.lastError
                  ? key.lastError
                  : 'Waiting for first check…'}
              </p>
            )}
          </div>
        );
      })}
      <div class="card-foot muted small">
        {latestGood ? `updated ${timeAgo(latestGood)}` : 'no data yet'}
      </div>
    </div>
  );
}
