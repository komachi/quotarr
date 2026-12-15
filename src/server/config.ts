import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { AuthMode, Role } from '../shared/types.js';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_URL: z.url().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DB_CLIENT: z.enum(['sqlite', 'pg']).optional(),
  DATABASE_URL: z.string().optional(),
  SQLITE_PATH: z.string().default('./data/quotarr.db'),
  PG_HOST: z.string().default('127.0.0.1'),
  PG_PORT: z.coerce.number().int().default(5432),
  PG_USER: z.string().default('postgres'),
  PG_PASSWORD: z.string().default(''),
  PG_DATABASE: z.string().default('quotarr'),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(168),
  ENCRYPTION_KEY: z.string().min(32, 'ENCRYPTION_KEY must be at least 32 characters'),
  AUTH_MODE: z.enum(['local', 'oidc']).default('local'),
  ADMIN_USERNAME: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  OIDC_ISSUER_URL: z.url().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  OIDC_REDIRECT_URI: z.string().optional(),
  OIDC_SCOPES: z.string().default('openid profile email'),
  OIDC_ROLES_CLAIM: z.string().default('roles'),
  OIDC_ROLE_MAP: z.string().default('{"admin":["quotarr-admins"],"viewer":["*"]}'),
  OIDC_USERNAME_CLAIM: z.string().default('preferred_username'),
  OIDC_EMAIL_CLAIM: z.string().default('email'),
  OIDC_NAME_CLAIM: z.string().default('name'),
  POLL_INTERVAL_SECONDS: z.coerce.number().int().min(30).default(900),
  REFRESH_COOLDOWN_SECONDS: z.coerce.number().int().min(0).default(60),
});

export interface OidcConfig {
  issuerUrl: string | null;
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string;
  scopes: string;
  rolesClaim: string;
  roleMap: Record<string, string[]>;
  usernameClaim: string;
  emailClaim: string;
  nameClaim: string;
}

export interface AppConfig {
  port: number;
  host: string;
  publicUrl: string;
  logLevel: string;
  dbClient: 'sqlite' | 'pg';
  databaseUrl: string | null;
  sqlitePath: string;
  pg: { host: string; port: number; user: string; password: string; database: string };
  sessionSecret: string;
  sessionTtlHours: number;
  secureCookies: boolean;
  encryptionKey: Buffer;
  authMode: AuthMode;
  adminUsername: string | null;
  adminPassword: string | null;
  oidc: OidcConfig;
  pollIntervalSeconds: number;
  refreshCooldownSeconds: number;
}

const roleMapSchema = z.record(z.string(), z.array(z.string()));

/** Reads VAR_FILE (Docker-secrets style); the direct VAR value takes precedence. */
function resolveEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (direct?.trim()) return direct.trim();
  const filePath = env[`${name}_FILE`];
  if (!filePath?.trim()) return undefined;
  let content: string;
  try {
    content = readFileSync(filePath.trim(), 'utf8');
  } catch {
    throw new Error(`Cannot read ${name}_FILE (${filePath.trim()})`);
  }
  const value = content.trim();
  if (!value) throw new Error(`${name}_FILE (${filePath.trim()}) is empty`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const sessionSecret = resolveEnv(env, 'SESSION_KEY') ?? resolveEnv(env, 'SESSION_SECRET');
  if (!sessionSecret || sessionSecret.length < 16) {
    throw new Error(
      'SESSION_KEY (or SESSION_SECRET), or SESSION_KEY_FILE, must be set to at least 16 characters',
    );
  }
  const encryptionKeyValue = resolveEnv(env, 'ENCRYPTION_KEY');
  if (!encryptionKeyValue || encryptionKeyValue.length < 32) {
    throw new Error(
      'ENCRYPTION_KEY (or ENCRYPTION_KEY_FILE) must be set to at least 32 characters',
    );
  }
  const normalized = {
    ...env,
    SESSION_SECRET: sessionSecret,
    ENCRYPTION_KEY: encryptionKeyValue,
    PG_PASSWORD: resolveEnv(env, 'PG_PASSWORD'),
    OIDC_CLIENT_ID: resolveEnv(env, 'OIDC_CLIENT_ID'),
    OIDC_CLIENT_SECRET: resolveEnv(env, 'OIDC_CLIENT_SECRET'),
  };
  const parsed = envSchema.safeParse(normalized);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }
  const e = parsed.data;

  const dbClient = e.DB_CLIENT ?? (e.DATABASE_URL?.startsWith('postgres') ? 'pg' : 'sqlite');

  const encryptionKey = createHash('sha256').update(e.ENCRYPTION_KEY, 'utf8').digest();

  let roleMap: Record<string, string[]>;
  try {
    const raw: unknown = JSON.parse(e.OIDC_ROLE_MAP);
    const checked = roleMapSchema.safeParse(raw);
    if (!checked.success) throw new Error('bad shape');
    roleMap = checked.data;
  } catch {
    throw new Error(
      'OIDC_ROLE_MAP must be a JSON object mapping role names to arrays of claim values',
    );
  }

  if (e.AUTH_MODE === 'oidc') {
    const missing = ['OIDC_ISSUER_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'].filter(
      (key) => !normalized[key as keyof typeof normalized],
    );
    if (missing.length > 0) {
      throw new Error(`AUTH_MODE=oidc requires: ${missing.join(', ')} (direct or _FILE)`);
    }
  }

  if ((e.ADMIN_USERNAME && !e.ADMIN_PASSWORD) || (!e.ADMIN_USERNAME && e.ADMIN_PASSWORD)) {
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD must be set together');
  }

  const publicUrl = (e.PUBLIC_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, '');

  return {
    port: e.PORT,
    host: e.HOST,
    publicUrl,
    logLevel: e.LOG_LEVEL,
    dbClient,
    databaseUrl: e.DATABASE_URL ?? null,
    sqlitePath: e.SQLITE_PATH,
    pg: {
      host: e.PG_HOST,
      port: e.PG_PORT,
      user: e.PG_USER,
      password: e.PG_PASSWORD,
      database: e.PG_DATABASE,
    },
    sessionSecret: e.SESSION_SECRET,
    sessionTtlHours: e.SESSION_TTL_HOURS,
    secureCookies: publicUrl.startsWith('https://'),
    encryptionKey,
    authMode: e.AUTH_MODE,
    adminUsername: e.ADMIN_USERNAME ?? null,
    adminPassword: e.ADMIN_PASSWORD ?? null,
    oidc: {
      issuerUrl: e.OIDC_ISSUER_URL ?? null,
      clientId: e.OIDC_CLIENT_ID ?? null,
      clientSecret: e.OIDC_CLIENT_SECRET ?? null,
      redirectUri: e.OIDC_REDIRECT_URI ?? `${publicUrl}/api/auth/oidc/callback`,
      scopes: e.OIDC_SCOPES,
      rolesClaim: e.OIDC_ROLES_CLAIM,
      roleMap,
      usernameClaim: e.OIDC_USERNAME_CLAIM,
      emailClaim: e.OIDC_EMAIL_CLAIM,
      nameClaim: e.OIDC_NAME_CLAIM,
    },
    pollIntervalSeconds: e.POLL_INTERVAL_SECONDS,
    refreshCooldownSeconds: e.REFRESH_COOLDOWN_SECONDS,
  };
}

export type { Role };
