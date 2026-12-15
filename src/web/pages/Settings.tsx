import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { ApiKeyPublic, ProviderWithKeys, Role, UserPublic } from '../../shared/types.js';
import { ApiError, api, errorMessage } from '../lib/api.js';
import { loadProviders, meta, providers, session } from '../stores.js';

type Tab = 'providers' | 'users';

export function Settings(_props: { path?: string }) {
  const [tab, setTab] = useState<Tab>('providers');

  if (session.value?.role !== 'admin') {
    return (
      <div class="card">
        <p>Admin access required.</p>
      </div>
    );
  }

  return (
    <div>
      <div class="tabs">
        <button
          type="button"
          class={tab === 'providers' ? 'tab active' : 'tab'}
          onClick={() => setTab('providers')}
        >
          Providers & keys
        </button>
        {meta.value?.authMode === 'local' && (
          <button
            type="button"
            class={tab === 'users' ? 'tab active' : 'tab'}
            onClick={() => setTab('users')}
          >
            Users
          </button>
        )}
      </div>
      {tab === 'providers' && <ProvidersTab />}
      {tab === 'users' && <UsersTab />}
    </div>
  );
}

interface DeviceSession {
  id: string;
  verificationUrl: string;
  interval: number;
}

function ProvidersTab() {
  const [error, setError] = useState<string | null>(null);
  const types = meta.value?.providerTypes ?? [];
  const [type, setType] = useState(types[0]?.type ?? 'zai');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState(
    String(types[0]?.defaultConfig.baseUrl ?? 'https://api.z.ai'),
  );
  const [apiKey, setApiKey] = useState('');
  const [device, setDevice] = useState<DeviceSession | null>(null);
  const [deviceProviderId, setDeviceProviderId] = useState<string | null>(null);
  const [editingProvider, setEditingProvider] = useState<ProviderWithKeys | null>(null);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    void loadProviders();
  }, []);

  function onTypeChange(newType: string) {
    setType(newType);
    const def = types.find((t) => t.type === newType);
    if (def?.defaultConfig.baseUrl) setBaseUrl(String(def.defaultConfig.baseUrl));
  }

  async function startConnect(providerId?: string) {
    setError(null);
    setConnecting(true);
    try {
      const res = await api<DeviceSession>('/qwencloud/device/start', {
        method: 'POST',
        body: { label: label || undefined, providerId },
      });
      setDeviceProviderId(providerId ?? null);
      setDevice(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setConnecting(false);
    }
  }

  const closeDevice = useCallback(() => setDevice(null), []);
  const deviceDone = useCallback(() => {
    setDevice(null);
    setLabel('');
    void loadProviders();
  }, []);
  async function restartDevice(): Promise<DeviceSession> {
    const res = await api<DeviceSession>('/qwencloud/device/start', {
      method: 'POST',
      body: { label: label || undefined, providerId: deviceProviderId ?? undefined },
    });
    setDevice(res);
    return res;
  }

  async function addProvider(event: Event) {
    event.preventDefault();
    setError(null);
    if (type === 'qwencloud') return;
    try {
      await api('/providers', {
        method: 'POST',
        body: {
          type,
          label: label || type,
          config: type === 'qwencloud' ? {} : { baseUrl },
          apiKey: { value: apiKey },
        },
      });
      setLabel('');
      setApiKey('');
      await loadProviders();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div>
      {error && <div class="alert error">{error}</div>}
      <div class="card">
        <h3>Add provider</h3>
        <form onSubmit={addProvider} class="form-row">
          <label>
            Provider
            <select
              value={type}
              onChange={(e) => onTypeChange((e.target as HTMLSelectElement).value)}
            >
              {types.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.displayName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Label
            <input
              value={label}
              onInput={(e) => setLabel((e.target as HTMLInputElement).value)}
              placeholder="My account"
            />
          </label>
          {type === 'qwencloud' ? (
            <button
              type="button"
              class="btn primary"
              disabled={connecting}
              onClick={() => void startConnect()}
            >
              {connecting ? 'Connecting…' : 'Connect account'}
            </button>
          ) : (
            <>
              <label>
                Base URL
                <input
                  value={baseUrl}
                  onInput={(e) => setBaseUrl((e.target as HTMLInputElement).value)}
                />
              </label>
              <label>
                API key (stored encrypted)
                <input
                  type="password"
                  required
                  value={apiKey}
                  onInput={(e) => setApiKey((e.target as HTMLInputElement).value)}
                  placeholder="sk-…"
                />
              </label>
              <button type="submit" class="btn primary">
                Add
              </button>
            </>
          )}
        </form>
      </div>
      <div class="card">
        <h3>Providers</h3>
        {providers.value.length === 0 && <p class="muted">No providers yet.</p>}
        {providers.value.length > 0 && (
          <table class="keys">
            <thead>
              <tr>
                <th>Label</th>
                <th>Type</th>
                <th>Base URL</th>
                <th>Credential</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {providers.value.map((provider) => (
                <ProviderRow
                  key={provider.id}
                  provider={provider}
                  onError={setError}
                  onReconnect={(id) => void startConnect(id)}
                  onEditEndpoints={setEditingProvider}
                  connecting={connecting}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
      {device && (
        <DeviceModal
          session={device}
          onClose={closeDevice}
          onDone={deviceDone}
          onRetry={restartDevice}
        />
      )}
      {editingProvider && (
        <EndpointsModal provider={editingProvider} onClose={() => setEditingProvider(null)} />
      )}
    </div>
  );
}

function DeviceModal({
  session,
  onClose,
  onDone,
  onRetry,
}: {
  session: DeviceSession;
  onClose: () => void;
  onDone: () => void;
  onRetry: () => Promise<DeviceSession>;
}) {
  const [state, setState] = useState<'pending' | 'failed'>('pending');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setState('pending');
    setError(null);
    setCopied(false);
  }, [session]);

  async function handleRetry() {
    setRetrying(true);
    try {
      await onRetry();
    } catch (err) {
      setState('failed');
      setError(errorMessage(err));
    } finally {
      setRetrying(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(session.verificationUrl);
    } catch {
      linkRef.current?.select();
      document.execCommand('copy');
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  useEffect(() => {
    let stopped = false;
    let transientFailures = 0;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await api<{ status: string; error: string | null }>(
            `/qwencloud/device/${session.id}`,
          );
          if (stopped) return;
          transientFailures = 0;
          if (res.status === 'complete') {
            clearInterval(timer);
            onDone();
          } else if (res.status !== 'pending') {
            clearInterval(timer);
            setState('failed');
            setError(res.error ?? `Login ${res.status}`);
          }
        } catch (err) {
          if (stopped) return;
          const status = err instanceof ApiError ? err.status : 0;
          // Backend restarting or upstream hiccup: keep polling briefly
          if (status === 0 || status === 502 || status === 503 || status === 504) {
            transientFailures += 1;
            if (transientFailures < 4) return;
          }
          clearInterval(timer);
          setState('failed');
          setError(
            status === 404
              ? 'Login session expired (server may have restarted) — start again.'
              : errorMessage(err),
          );
        }
      })();
    }, Math.max(session.interval, 5) * 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [session, onDone]);

  return (
    <div class="modal-overlay">
      <div class="card modal">
        <h3>Connect QwenCloud</h3>
        {state === 'pending' ? (
          <>
            <p>Open the verification page and approve the login for this Quotarr instance:</p>
            <div class="link-field">
              <input
                ref={linkRef}
                class="mono"
                readOnly
                value={session.verificationUrl}
                onFocus={(e) => (e.target as HTMLInputElement).select()}
              />
              <button
                type="button"
                class="btn"
                onClick={() => window.open(session.verificationUrl, '_blank', 'noreferrer')}
              >
                Open
              </button>
              <button type="button" class="btn" onClick={() => void copyLink()}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p class="muted">Waiting for approval…</p>
          </>
        ) : (
          <div class="alert error">{error}</div>
        )}
        <div class="row">
          {state === 'failed' && (
            <button
              type="button"
              class="btn primary"
              disabled={retrying}
              onClick={() => void handleRetry()}
            >
              {retrying ? 'Retrying…' : 'Try again'}
            </button>
          )}
          <button type="button" class="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function credentialText(key: ApiKeyPublic): string {
  return key.keyHint ? `••••${key.keyHint}` : 'stored';
}

function providerStatus(provider: ProviderWithKeys): 'ok' | 'error' | 'unknown' {
  if (provider.keys.some((k) => k.lastStatus === 'error')) return 'error';
  if (provider.keys.length > 0 && provider.keys.every((k) => k.lastStatus === 'ok')) return 'ok';
  return 'unknown';
}

function tokenExpiry(key: ApiKeyPublic): { expired: boolean; text: string } | null {
  if (!key.expiresAt) return null;
  const time = new Date(key.expiresAt).getTime();
  if (Number.isNaN(time)) return null;
  if (time <= Date.now()) return { expired: true, text: 'token expired' };
  const hours = Math.floor((time - Date.now()) / 3600_000);
  const text =
    hours >= 24 ? `token expires in ${Math.floor(hours / 24)}d` : `token expires in ${hours}h`;
  return { expired: false, text };
}

function ProviderRow({
  provider,
  onError,
  onReconnect,
  onEditEndpoints,
  connecting,
}: {
  provider: ProviderWithKeys;
  onError: (message: string) => void;
  onReconnect: (providerId: string) => void;
  onEditEndpoints: (provider: ProviderWithKeys) => void;
  connecting: boolean;
}) {
  const hasApiKey = provider.keys.some((k) => k.credentialKind === 'api_key');
  const hasOAuthToken = provider.keys.some((k) => k.credentialKind === 'oauth_token');
  const status = providerStatus(provider);
  const expiry = provider.keys.map(tokenExpiry).find((e) => e !== null) ?? null;

  async function rename() {
    const value = window.prompt('New provider label:', provider.label);
    const label = value?.trim();
    if (!label || label === provider.label) return;
    try {
      await api(`/providers/${provider.id}`, { method: 'PATCH', body: { label } });
      await loadProviders();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function replaceKey() {
    const value = window.prompt(`New API key for "${provider.label}" (stored encrypted):`);
    if (!value) return;
    try {
      await api(`/providers/${provider.id}`, { method: 'PATCH', body: { apiKey: { value } } });
      await loadProviders();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function toggleEnabled() {
    try {
      await api(`/providers/${provider.id}`, {
        method: 'PATCH',
        body: { enabled: !provider.enabled },
      });
      await loadProviders();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function removeProvider() {
    if (!window.confirm(`Delete provider "${provider.label}" with its credentials and history?`)) {
      return;
    }
    try {
      await api(`/providers/${provider.id}`, { method: 'DELETE' });
      await loadProviders();
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  return (
    <tr>
      <td>
        {provider.label} {!provider.enabled && <span class="badge warn">disabled</span>}
      </td>
      <td>
        <span class="badge">{provider.type}</span>
      </td>
      <td class="mono small">
        {String(provider.config.baseUrl ?? provider.config.apiEndpoint ?? '')}
      </td>
      <td class="mono">
        {provider.keys.map(credentialText).join(', ') || '—'}
        {expiry &&
          (expiry.expired ? (
            <span class="badge danger"> {expiry.text}</span>
          ) : (
            <span class="muted small"> {expiry.text}</span>
          ))}
      </td>
      <td>
        <span class={`status ${status}`}>{status}</span>
      </td>
      <td>
        <div class="row">
          {provider.type === 'qwencloud' && hasOAuthToken && (
            <button
              type="button"
              class="btn small"
              disabled={connecting}
              onClick={() => onReconnect(provider.id)}
            >
              {connecting ? 'Connecting…' : 'Reconnect'}
            </button>
          )}
          {hasApiKey && provider.type !== 'qwencloud' && (
            <button type="button" class="btn small" onClick={() => void replaceKey()}>
              Replace key
            </button>
          )}
          <button type="button" class="btn small" onClick={() => void rename()}>
            Rename
          </button>
          <button type="button" class="btn small" onClick={() => onEditEndpoints(provider)}>
            Endpoints
          </button>
          <button type="button" class="btn small" onClick={() => void toggleEnabled()}>
            {provider.enabled ? 'Disable' : 'Enable'}
          </button>
          <button type="button" class="btn small danger" onClick={() => void removeProvider()}>
            Delete
          </button>
        </div>
      </td>
    </tr>
  );
}

const ENDPOINT_FIELDS: Record<string, { key: string; label: string; fallback: string }[]> = {
  zai: [
    { key: 'baseUrl', label: 'Base URL', fallback: 'https://api.z.ai' },
    {
      key: 'usagePath',
      label: 'Usage path',
      fallback: '/api/monitor/usage/quota/limit',
    },
  ],
  openrouter: [{ key: 'baseUrl', label: 'Base URL', fallback: 'https://openrouter.ai' }],
  qwencloud: [
    {
      key: 'authEndpoint',
      label: 'Auth endpoint (device login)',
      fallback: 'https://t.qwencloud.com',
    },
    {
      key: 'apiEndpoint',
      label: 'API endpoint (flat gateway)',
      fallback: 'https://cli.qwencloud.com',
    },
    {
      key: 'csDataEndpoint',
      label: 'CS-data endpoint (personal quota)',
      fallback: 'https://ap-southeast-1-cs-data.qwencloud.com',
    },
  ],
};

function EndpointsModal({
  provider,
  onClose,
}: {
  provider: ProviderWithKeys;
  onClose: () => void;
}) {
  const fields = ENDPOINT_FIELDS[provider.type] ?? [
    { key: 'baseUrl', label: 'Base URL', fallback: '' },
  ];
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, String(provider.config[f.key] ?? f.fallback)])),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/providers/${provider.id}`, {
        method: 'PATCH',
        body: { config: values },
      });
      await loadProviders();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="modal-overlay">
      <div class="card modal">
        <h3>Endpoints — {provider.label}</h3>
        {error && <div class="alert error">{error}</div>}
        {fields.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              value={values[f.key] ?? ''}
              onInput={(e) =>
                setValues({ ...values, [f.key]: (e.target as HTMLInputElement).value })
              }
            />
          </label>
        ))}
        <div class="row">
          <button type="button" class="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function UsersTab() {
  const [users, setUsers] = useState<UserPublic[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('viewer');

  async function load() {
    try {
      setUsers(await api<UserPublic[]>('/users'));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function addUser(event: Event) {
    event.preventDefault();
    setError(null);
    try {
      await api('/users', { method: 'POST', body: { username, password, role } });
      setUsername('');
      setPassword('');
      setRole('viewer');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function changeRole(user: UserPublic, newRole: Role) {
    setError(null);
    try {
      await api(`/users/${user.id}`, { method: 'PATCH', body: { role: newRole } });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function resetPassword(user: UserPublic) {
    const pw = window.prompt(`New password for ${user.username} (min 8 characters):`);
    if (!pw) return;
    setError(null);
    try {
      await api(`/users/${user.id}/password`, { method: 'POST', body: { password: pw } });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function removeUser(user: UserPublic) {
    if (!window.confirm(`Delete user "${user.username}"?`)) return;
    setError(null);
    try {
      await api(`/users/${user.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div>
      {error && <div class="alert error">{error}</div>}
      <div class="card">
        <h3>Users</h3>
        <table class="keys">
          <thead>
            <tr>
              <th>Username</th>
              <th>Role</th>
              <th>Source</th>
              <th>Last login</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td>{user.username}</td>
                <td>
                  <select
                    value={user.role}
                    onChange={(e) =>
                      void changeRole(user, (e.target as HTMLSelectElement).value as Role)
                    }
                  >
                    <option value="viewer">viewer</option>
                    <option value="admin">admin</option>
                  </select>
                </td>
                <td>
                  <span class="badge">{user.source}</span>
                </td>
                <td class="muted">{user.lastLoginAt ?? 'never'}</td>
                <td>
                  <div class="row">
                    {user.source === 'local' && (
                      <button
                        type="button"
                        class="btn small"
                        onClick={() => void resetPassword(user)}
                      >
                        Reset password
                      </button>
                    )}
                    <button
                      type="button"
                      class="btn small danger"
                      onClick={() => void removeUser(user)}
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form onSubmit={addUser} class="form-row">
          <label>
            Username
            <input
              value={username}
              onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            />
          </label>
          <label>
            Role
            <select
              value={role}
              onChange={(e) => setRole((e.target as HTMLSelectElement).value as Role)}
            >
              <option value="viewer">viewer</option>
              <option value="admin">admin</option>
            </select>
          </label>
          <button type="submit" class="btn primary">
            Add user
          </button>
        </form>
      </div>
    </div>
  );
}
