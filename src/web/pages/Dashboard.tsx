import { useEffect, useState } from 'preact/hooks';
import { Link } from 'preact-router';
import type { ProviderWithKeys } from '../../shared/types.js';
import { ProviderCard } from '../components/ProviderCard.js';
import { api, errorMessage } from '../lib/api.js';
import { loadProviders, meta, providers, providersError, session } from '../stores.js';

function latestAttempt(provider: ProviderWithKeys): string | undefined {
  return provider.keys
    .map((k) => k.latest?.fetchedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop();
}

export function Dashboard(_props: { path?: string; default?: boolean }) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void loadProviders();
    const timer = setInterval(() => void loadProviders(), 30_000);
    const ticker = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      clearInterval(ticker);
    };
  }, []);

  const cooldownMsCfg = (meta.value?.refreshCooldownSeconds ?? 60) * 1000;
  const list = providers.value.filter((provider) => provider.enabled);
  const remaining = (provider: ProviderWithKeys): number => {
    const t = latestAttempt(provider);
    return t ? Math.max(0, cooldownMsCfg - (now - Date.parse(t))) : 0;
  };
  const eligible = list.filter((provider) => remaining(provider) === 0);
  const waitSecs =
    list.length > 0 && eligible.length === 0
      ? Math.ceil(Math.min(...list.map(remaining)) / 1000)
      : 0;

  async function refreshAll() {
    setRefreshing(true);
    setRefreshError(null);
    const results = await Promise.allSettled(
      eligible.map((provider) => api(`/providers/${provider.id}/refresh`, { method: 'POST' })),
    );
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed.length > 0) {
      setRefreshError(errorMessage(failed[0].reason));
    }
    await loadProviders();
    setRefreshing(false);
  }

  return (
    <div>
      <div class="page-head">
        <button
          type="button"
          class="btn"
          disabled={refreshing || list.length === 0 || eligible.length === 0}
          title={
            eligible.length === 0 && list.length > 0
              ? `All providers were refreshed recently — next available in ${waitSecs}s`
              : `Refresh ${eligible.length} provider(s) whose quota is older than the cooldown`
          }
          onClick={() => void refreshAll()}
        >
          {refreshing
            ? 'Refreshing…'
            : eligible.length === 0 && list.length > 0
              ? `Refresh (${waitSecs}s)`
              : 'Refresh'}
        </button>
      </div>
      {providersError.value && <div class="alert error">{providersError.value}</div>}
      {refreshError && <div class="alert error">{refreshError}</div>}
      {list.length === 0 ? (
        <div class="card empty">
          <p>No providers configured yet.</p>
          {session.value?.role === 'admin' ? (
            <p class="muted">
              Add a provider in <Link href="/settings">Settings</Link>.
            </p>
          ) : (
            <p class="muted">Ask an administrator to add a provider.</p>
          )}
        </div>
      ) : (
        <div class="grid">
          {list.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              now={now}
              cooldownSeconds={meta.value?.refreshCooldownSeconds ?? 60}
            />
          ))}
        </div>
      )}
    </div>
  );
}
