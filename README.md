# Quotarr

Self-hosted dashboard to monitor LLM provider quotas. Supports **z.ai (GLM Coding Plan)** and
**OpenRouter**, built to add more providers over time.

- **Backend**: Node.js + Fastify (TypeScript)
- **Frontend**: Preact + Vite (dark theme, quota bars, reset countdowns)
- **Storage**: SQLite (default) or PostgreSQL — schema managed by knex migrations. Only the
  latest successful quota check per credential is kept, plus the latest error if it is newer —
  no history accumulation.
- **Credentials**: API keys stored encrypted in the database (AES-256-GCM), managed in the
  web UI; QwenCloud connects via OAuth device flow
- **Accounts**: local users with `viewer` / `admin` roles (admin bootstrap via env), or
  OIDC-only mode with roles mapped from IdP claims

## Quick start (bare metal)

```sh
npm ci
cp .env.example .env        # set SESSION_KEY, ADMIN_PASSWORD, ENCRYPTION_KEY
npm run build
npm start                   # auto-migrates, serves UI + API on :8080
```

Development (API on :8080, Vite dev server with proxy on :5173):

```sh
npm run dev
```

## Quick start (Docker)

On every push to `master` (and on `v*` tags), CI publishes the image to the GitHub Container
Registry as `ghcr.io/<owner>/<repo>:latest` — you can pull it without building:

```sh
docker run -d --name quotarr -p 8080:8080 -v quotarr-data:/data \
  -e SESSION_KEY=... -e ENCRYPTION_KEY=... ghcr.io/<owner>/<repo>:latest
```

To build locally instead:

```sh
cd docker
echo "SESSION_KEY=$(openssl rand -hex 32)" > .env
echo "ADMIN_PASSWORD=\$2b\$10\$f8TpeJv/TUuEpZh9EurhKuKCYju3jiMYZiYzFLerSrkMTSg5zvEQq" >> .env  # password: change-me
echo "ENCRYPTION_KEY=$(openssl rand -hex 32)" >> .env
docker compose up -d --build
```

PostgreSQL instead of SQLite:

```sh
docker compose --profile pg up -d
# add to docker/.env:
#   DB_CLIENT=pg
#   DATABASE_URL=postgres://quotarr:quotarr@postgres:5432/quotarr
```

## Configuration

All configuration is environment-driven and validated at startup (see `.env.example`).

Secrets can be supplied via files (Docker-secrets style) instead of inline values:
`SESSION_KEY_FILE`, `ENCRYPTION_KEY_FILE`, `PG_PASSWORD_FILE`, `OIDC_CLIENT_ID_FILE`,
`OIDC_CLIENT_SECRET_FILE`. The direct variable wins when both are set; file content is
trimmed, and unreadable/empty files fail startup. PostgreSQL connection parts are
`PG_HOST` / `PG_PORT` / `PG_USER` / `PG_PASSWORD` / `PG_DATABASE`.

| Variable                                                    | Default                                       | Purpose                                                                         |
| ----------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------- |
| `PORT` / `HOST`                                             | `8080` / `0.0.0.0`                            | Listen address                                                                  |
| `PUBLIC_URL`                                                | `http://localhost:$PORT`                      | External URL (OIDC redirect, secure cookies)                                    |
| `DB_CLIENT`                                                 | `sqlite`                                      | `sqlite` or `pg` (inferred from `DATABASE_URL`)                                 |
| `SQLITE_PATH`                                               | `./data/quotarr.db`                           | SQLite file (WAL mode)                                                          |
| `DATABASE_URL` / `PG*`                                      | —                                             | PostgreSQL connection                                                           |
| `SESSION_KEY`                                               | **required**                                  | Session secret (≥16 chars); `SESSION_SECRET` accepted as alias                  |
| `SESSION_TTL_HOURS`                                         | `168`                                         | Session lifetime                                                                |
| `ENCRYPTION_KEY`                                            | **required**                                  | Any string ≥32 chars; AES-256 key derived via SHA-256. Encrypts all credentials |
| `AUTH_MODE`                                                 | `local`                                       | `local` or `oidc`                                                               |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD`                         | —                                             | Bootstrap admin (local mode, empty users table); password as bcrypt hash        |
| `OIDC_ISSUER_URL` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | —                                             | Required in oidc mode                                                           |
| `OIDC_REDIRECT_URI`                                         | `$PUBLIC_URL/api/auth/oidc/callback`          | Register this at your IdP                                                       |
| `OIDC_ROLES_CLAIM`                                          | `roles`                                       | Claim holding roles/groups                                                      |
| `OIDC_ROLE_MAP`                                             | `{"admin":["quotarr-admins"],"viewer":["*"]}` | Claim values → role; first match wins, fallback viewer                          |
| `POLL_INTERVAL_SECONDS`                                     | `900`                                         | Quota poll interval (per-instance override via API)                             |
| `REFRESH_COOLDOWN_SECONDS`                                  | `60`                                          | Minimum age of last check before manual refresh (0 disables)                    |

### Auth modes

- **local**: username/password accounts (bcrypt). The env admin is seeded only when the
  users table is empty. Admins manage users, providers, keys, and settings in the UI.
- **oidc**: login happens exclusively through the OIDC provider (Authorization Code + PKCE).
  Users are provisioned just-in-time on first login; roles are re-evaluated from the configured
  claim on every login. Local login and user management are disabled — accounts live in your IdP.

### Credentials

All credentials are stored **encrypted in the database** (AES-256-GCM using `ENCRYPTION_KEY`)
and managed exclusively in the web UI — there are no env-var or file-based credentials.

- A provider is a single entity: **type + label + endpoints + required API key**.
  Settings lists added providers; credentials belong to the provider and have no labels of
  their own. Replace a key via the provider's "Replace key" action.
- QwenCloud uses OAuth device-flow login instead of an API key (see below).
- Secrets are never returned by the API (only a last-4-char hint), never logged, and never
  included in error messages.

## z.ai adapter notes

z.ai does **not document a public quota API**. The adapter uses the same endpoint as the
platform's web usage-stats page (discovered from its frontend bundles):

```
GET {baseUrl}/api/monitor/usage/quota/limit      (Authorization: Bearer <API key>)
→ { code: 200, data: { level: "pro", limits: [
     { type, unit, number, usage, currentValue, remaining, percentage, nextResetTime, usageDetails }
   ] } }
```

- `unit` + `number`: window — 3 = hourly-based (5 hours), 6 = weekly, 5 = monthly.
  Unit 5 (`TIME_LIMIT`) is the **Web Search + Web Reader tool allowance** on coding plans
  (e.g. 1000 tool calls/month), not general API requests — labeled accordingly.
- `type`: `CREDIT_LIMIT`, `TOKENS_LIMIT`, `TIME_LIMIT` — mapped to credits/tokens/requests
- Semantics: `usage` = **total quota**, `currentValue` = **consumed**, `remaining` = left,
  `percentage` = percent used; token windows may report only `percentage`
- `nextResetTime`: epoch milliseconds

Both `baseUrl` and `usagePath` are configurable per provider instance. The **raw payload is
stored with every snapshot**, so if the unofficial endpoint changes, the mapping can be fixed
in `src/server/providers/zai/normalize.ts` without losing the stored raw payload (a tolerant fallback walker
handles older/changed shapes). Poll conservatively (default 15 minutes) out of respect for the
platform's fair-use policy.

## OpenRouter adapter notes

Uses OpenRouter's official APIs:

- `GET {baseUrl}/api/v1/key` — works with any API key: lifetime/window usage, spend limit
  (`limit`, `limit_remaining`, `limit_reset` daily/weekly/monthly with UTC reset countdowns),
  and the free-model daily request quota.
- `GET {baseUrl}/api/v1/credits` — account credits (`total_credits` / `total_usage`). Requires a
  **management key**; with a regular inference key it returns 403 and is silently skipped.

## QwenCloud Token Plan adapter notes

Monitors **Token Plan Individual and Team** quotas (edition auto-detected). QwenCloud's quota
APIs are console gateways that require an **OAuth access token** — Token Plan API keys
(`sk-sp-…`) work for model inference only, so there is **no API-key or env-var support** for
this provider.

- **Connect account** (Settings → Add provider → QwenCloud): Quotarr runs the OAuth device flow
  (`t.qwencloud.com`, PKCE) — open the verification URL, approve, and the token is stored
  encrypted with its expiry. **Reconnect** on a provider repeats the flow and replaces the token.
  OAuth is the only credential path for QwenCloud — there is no token paste or API-key option.
- **Minimal permissions**: login requests only `usage:read` (Usage & Billing) — enough for
  quota monitoring, no API-key management or model access.
- **Tokens expire** and QwenCloud exposes no refresh mechanism; the dashboard shows an expiry
  badge and expired credentials stop polling with a "reconnect" error until renewed.
- Metrics:
  - **Individual**: weekly / subscription-month **percentage** windows with reset countdowns
    (the personal API reports ratios, not absolute credits; absolute values are deliberately not
    derived because mid-cycle upgrades change the effective quota).
  - **Team**: absolute credit bars per seat type and in aggregate (`TotalValue` /
    `SurplusValue` from `GetSeatSubscriptionSummary` / `GetSubscriptionSummary`) with
    `NextCycleFlushTime` reset countdowns.
  - Subscription tier/period and tier caps are kept in the stored raw payload.
- Endpoints (configurable per provider via the API): `cli.qwencloud.com` (flat gateway + derived
  `cliAccessToken`), `ap-southeast-1-cs-data.qwencloud.com` (personal subscription/usage),
  `t.qwencloud.com` (device login). These are unofficial console APIs — raw payloads are stored
  with every snapshot so mapping changes don't lose the stored payload. Poll conservatively.

## Adding a provider

1. Create `src/server/providers/<type>/index.ts` implementing `QuotaProvider`
   (`src/server/providers/types.ts`): `type`, `displayName`, `defaultConfig`,
   `validateConfig`, `fetchQuotas({ apiKey, config, signal }) → { metrics, raw }`.
2. Register it in `src/server/providers/registry.ts`.

The poller, API, and dashboard render any provider generically — no UI changes needed.
Metrics follow the shared `QuotaMetric` shape (`used` / `limit` / `remaining` / `unit` /
`resetsAt`), so bars and countdowns work automatically.

## Development

```sh
npm run dev         # server (tsx watch) + Vite dev server
npm test            # vitest (SQLite in-memory; PG test runs when TEST_PG_URL is set)
npm run typecheck   # tsc --noEmit
npm run lint        # biome check (lint + format)
npm run lint:fix    # biome check --write
npm run build       # dist/web (Vite) + dist/server (tsc)
npm run migrate     # apply migrations manually (also automatic at startup)
```

`npm run dev` supplies dev defaults when unset: `ADMIN_USERNAME=test` and
`ADMIN_PASSWORD=<bcrypt hash of "test">` (log in with **test / test**), plus default
`SESSION_KEY` and `ENCRYPTION_KEY`. Export your own values to override.

PG migration test locally:

```sh
TEST_PG_URL=postgres://quotarr:quotarr@localhost:5432/quotarr npx vitest run tests/migrations.pg.test.ts
```

## Security notes

- Server-side sessions in the DB (httpOnly, SameSite=Lax, secure behind HTTPS), sliding expiry.
- CSRF double-submit token on all mutating API routes.
- Login and manual refresh are rate-limited; global per-user/IP rate limit.
- DB-stored keys encrypted at rest; keep `ENCRYPTION_KEY` stable — changing it makes stored
  keys undecryptable.
- Run behind a reverse proxy with TLS for anything beyond localhost; set `PUBLIC_URL` accordingly.
