import type { FastifyInstance } from 'fastify';
import { afterEach } from 'vitest';
import { buildApp } from '../src/server/app.js';
import { type AppConfig, loadConfig } from '../src/server/config.js';
import { createKnex } from '../src/server/db/knex.js';
import { Poller } from '../src/server/poller/scheduler.js';
import { seedAdmin } from '../src/server/services/users.js';

const activePollers: Poller[] = [];

afterEach(() => {
  for (const poller of activePollers.splice(0)) poller.stop();
});

export const TEST_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

export const ADMIN_PASSWORD = 'admin-password-123';

export interface TestContext {
  app: FastifyInstance;
  knex: ReturnType<typeof createKnex>;
  config: AppConfig;
  poller: Poller;
}

export async function setupTest(
  overrides: Record<string, string | undefined> = {},
): Promise<TestContext> {
  const config = loadConfig({
    NODE_ENV: 'test',
    SESSION_SECRET: 'test-session-secret-0123456789',
    DB_CLIENT: 'sqlite',
    SQLITE_PATH: ':memory:',
    AUTH_MODE: 'local',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD,
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    LOG_LEVEL: 'silent',
    ...overrides,
  });
  const knex = createKnex(config);
  await knex.migrate.latest();
  await seedAdmin(knex, config);
  const poller = new Poller(knex, config, { ...process.env, ...overrides });
  activePollers.push(poller);
  const app = await buildApp({ config, knex, poller });
  return { app, knex, config, poller };
}

export async function getCsrf(app: FastifyInstance): Promise<{ csrf: string; cookie: string }> {
  const res = await app.inject({ method: 'GET', url: '/api/meta' });
  const csrf = res.json().csrfToken as string;
  const cookieValue = res.cookies.find((c) => c.name === 'quotarr_csrf')?.value;
  return { csrf, cookie: `quotarr_csrf=${cookieValue}` };
}

export async function login(
  app: FastifyInstance,
  username = 'admin',
  password = ADMIN_PASSWORD,
): Promise<{ cookie: string; csrf: string }> {
  const { csrf, cookie } = await getCsrf(app);
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password },
    headers: { 'x-csrf-token': csrf, cookie },
  });
  if (res.statusCode !== 200) {
    throw new Error(`login failed: ${res.statusCode} ${res.body}`);
  }
  const sid = res.cookies.find((c) => c.name === 'quotarr_sid')?.value;
  return { cookie: `quotarr_sid=${sid}; ${cookie}`, csrf };
}

export const ZAI_FIXTURE = {
  code: 200,
  msg: 'Operation successful',
  success: true,
  data: {
    level: 'pro',
    limits: [
      {
        type: 'TIME_LIMIT',
        unit: 5,
        number: 1,
        usage: 1000,
        currentValue: 3,
        remaining: 997,
        percentage: 1,
        nextResetTime: Date.now() + 86400_000,
        usageDetails: [
          { modelCode: 'search-prime', usage: 3 },
          { modelCode: 'web-reader', usage: 0 },
        ],
      },
      {
        type: 'TOKENS_LIMIT',
        unit: 3,
        number: 5,
        percentage: 1,
        nextResetTime: Date.now() + 3600_000,
      },
      {
        type: 'TOKENS_LIMIT',
        unit: 6,
        number: 1,
        percentage: 4,
        nextResetTime: Date.now() + 86400_000,
      },
    ],
  },
};

export function stubZaiFetch(payload: unknown = ZAI_FIXTURE, status = 200) {
  const fn = async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  return fn;
}
