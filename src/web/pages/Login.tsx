import { useState } from 'preact/hooks';
import type { UserPublic } from '../../shared/types.js';
import { api, errorMessage } from '../lib/api.js';
import { meta, session } from '../stores.js';

export function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const oidcError = new URLSearchParams(window.location.search).get('error') === 'oidc';
  const mode = meta.value?.authMode ?? 'local';

  async function submit(event: Event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      session.value = await api<UserPublic>('/auth/login', {
        method: 'POST',
        body: { username, password },
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="login-wrap">
      <div class="card login-card">
        <h1>Quotarr</h1>
        <p class="muted">LLM provider quota dashboard</p>
        {oidcError && <div class="alert error">OIDC login failed. Please try again.</div>}
        {error && <div class="alert error">{error}</div>}
        {mode === 'oidc' ? (
          <a class="btn primary block" href="/api/auth/oidc/login">
            Sign in with OIDC
          </a>
        ) : (
          <form onSubmit={submit}>
            <label>
              Username
              <input
                value={username}
                onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
                autocomplete="username"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                value={password}
                onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                autocomplete="current-password"
              />
            </label>
            <button type="submit" class="btn primary block" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
