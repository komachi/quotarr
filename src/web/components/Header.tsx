import { Link } from 'preact-router';
import { logout, session } from '../stores.js';

export function Header({ url }: { url: string }) {
  const user = session.value;
  const onSettings = url.startsWith('/settings');
  return (
    <header class="topbar">
      <Link href="/" class="brand">
        Quotarr
      </Link>
      <nav>
        <Link href="/" class={onSettings ? '' : 'active'}>
          Dashboard
        </Link>
        {user?.role === 'admin' && (
          <Link href="/settings" class={onSettings ? 'active' : ''}>
            Settings
          </Link>
        )}
      </nav>
      <div class="user">
        <span class="muted">
          {user?.username} ({user?.role})
        </span>
        <button type="button" class="btn" onClick={() => void logout()}>
          Log out
        </button>
      </div>
    </header>
  );
}
