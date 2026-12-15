import { useEffect, useState } from 'preact/hooks';
import { getCurrentUrl, Router } from 'preact-router';
import { Header } from './components/Header.js';
import { Dashboard } from './pages/Dashboard.js';
import { Login } from './pages/Login.js';
import { Settings } from './pages/Settings.js';
import { init, session } from './stores.js';

export function App() {
  const [url, setUrl] = useState(getCurrentUrl());

  useEffect(() => {
    void init();
  }, []);

  const user = session.value;
  if (user === undefined) {
    return <div class="center muted">Loading…</div>;
  }
  if (!user) {
    return <Login />;
  }
  return (
    <div class="shell">
      <Header url={url} />
      <main>
        <Router onChange={(args) => setUrl(args.url)}>
          <Dashboard path="/" />
          <Settings path="/settings" />
          <Dashboard default />
        </Router>
      </main>
    </div>
  );
}
