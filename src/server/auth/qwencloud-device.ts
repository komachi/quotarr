import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { AppConfig } from '../config.js';
import { AppError, ProviderError } from '../errors.js';
import { keyHint } from '../keys/crypto.js';
import { DEFAULT_ENDPOINTS } from '../providers/qwencloud/gateway.js';
import { createKey, createProvider, replaceProviderKey } from '../services/providers.js';

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

interface PendingDevice {
  id: string;
  clientId: string;
  codeVerifier: string;
  deviceToken: string;
  authEndpoint: string;
  expiresAt: number;
  intervalMs: number;
  lastPoll: number;
  label: string;
  providerId: string | null;
  config: Record<string, unknown>;
  status: 'pending' | 'complete' | 'expired' | 'denied' | 'error';
  resultProviderId: string | null;
  error: string | null;
}

const pending = new Map<string, PendingDevice>();

function sweep(): void {
  const cutoff = Date.now() - 60_000;
  for (const [id, entry] of pending) {
    if (entry.expiresAt < cutoff) pending.delete(id);
  }
}

async function authPost(url: string, signal?: AbortSignal): Promise<Rec> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { Accept: 'application/json' }, signal });
  } catch (err) {
    throw new ProviderError(
      502,
      `Failed to reach QwenCloud login service: ${err instanceof Error ? err.message : 'network error'}`,
    );
  }
  const text = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { nonJsonResponse: text.slice(0, 2000) };
  }
  if (!res.ok) {
    throw new ProviderError(502, `QwenCloud login service returned HTTP ${res.status}`, payload);
  }
  if (!isRecord(payload)) {
    throw new ProviderError(502, 'Unrecognized QwenCloud login response', payload);
  }
  return payload;
}

function dataOf(payload: Rec): Rec {
  if (isRecord(payload.Data)) return payload.Data;
  if (isRecord(payload.data)) return payload.data;
  return payload;
}

function expireTimeToIso(value: unknown): string | null {
  if (typeof value === 'number' && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === 'string') {
    const time = Date.parse(value);
    if (!Number.isNaN(time)) return new Date(time).toISOString();
  }
  return null;
}

export interface DeviceStartResult {
  id: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export async function startDeviceLogin(
  knex: Knex,
  input: { label?: string; providerId?: string; config?: Record<string, unknown> },
): Promise<DeviceStartResult> {
  if (input.providerId) {
    const provider = await knex('provider_instances').where({ id: input.providerId }).first();
    if (!provider) throw new AppError(404, 'Provider not found');
    if (provider.type !== 'qwencloud')
      throw new AppError(400, 'Provider is not a QwenCloud provider');
  }

  sweep();
  // Fresh client_id per attempt: the auth server returns the existing pending
  // session (same link, old PKCE binding) for a reused client_id.
  const clientId = randomUUID();
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const authEndpoint =
    typeof input.config?.authEndpoint === 'string'
      ? input.config.authEndpoint
      : DEFAULT_ENDPOINTS.authEndpoint;

  // Quota monitoring only needs read-only usage access
  const url =
    `${authEndpoint}/cli/device/code?client_id=${encodeURIComponent(clientId)}&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256` +
    `&scope=${encodeURIComponent('usage:read')}`;
  const payload = await authPost(url, AbortSignal.timeout(15_000));
  const data = dataOf(payload);
  const deviceToken = typeof data.Token === 'string' ? data.Token : null;
  const verificationUrl = typeof data.VerificationUrl === 'string' ? data.VerificationUrl : null;
  if (!deviceToken || !verificationUrl) {
    throw new ProviderError(502, 'QwenCloud did not return a device code', payload);
  }
  const expiresIn = typeof data.ExpiresIn === 'number' && data.ExpiresIn > 0 ? data.ExpiresIn : 300;
  const interval = Math.max(typeof data.Interval === 'number' ? data.Interval : 5, 5);

  const id = randomUUID();
  pending.set(id, {
    id,
    clientId,
    codeVerifier,
    deviceToken,
    authEndpoint,
    expiresAt: Date.now() + expiresIn * 1000,
    intervalMs: interval * 1000,
    lastPoll: Date.now(),
    label: input.label?.trim() || 'QwenCloud',
    providerId: input.providerId ?? null,
    config: input.config ?? {},
    status: 'pending',
    resultProviderId: null,
    error: null,
  });
  return { id, verificationUrl, expiresIn, interval };
}

export interface DeviceStatusResult {
  status: PendingDevice['status'];
  providerId: string | null;
  error: string | null;
}

async function completeLogin(
  knex: Knex,
  config: AppConfig,
  entry: PendingDevice,
  credentials: Rec,
) {
  console.log(
    `[quotarr] QwenCloud login completed; credential fields: ${Object.keys(credentials).join(', ')}`,
  );
  const accessToken = typeof credentials.AccessToken === 'string' ? credentials.AccessToken : null;
  if (!accessToken) {
    throw new ProviderError(502, 'QwenCloud login completed without an access token', credentials);
  }
  const expiresAt = expireTimeToIso(credentials.ExpireTime);
  const envelope = JSON.stringify({
    access_token: accessToken,
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    ...(isRecord(credentials.User) ? { user: credentials.User } : {}),
  });
  const hint = keyHint(accessToken);
  const encryptionKey = config.encryptionKey;

  if (entry.providerId) {
    await replaceProviderKey(knex, entry.providerId, envelope, encryptionKey, {
      credentialKind: 'oauth_token',
      expiresAt,
      hint,
    });
    entry.resultProviderId = entry.providerId;
  } else {
    const provider = await createProvider(knex, {
      type: 'qwencloud',
      label: entry.label,
      config: entry.config,
    });
    await createKey(
      knex,
      provider.id,
      { value: envelope, credentialKind: 'oauth_token', expiresAt, hint },
      encryptionKey,
    );
    entry.resultProviderId = provider.id;
  }
}

export async function deviceLoginStatus(
  knex: Knex,
  config: AppConfig,
  id: string,
): Promise<DeviceStatusResult> {
  sweep();
  const entry = pending.get(id);
  if (!entry) throw new AppError(404, 'Device login not found or expired');

  if (entry.status === 'pending' && Date.now() > entry.expiresAt) {
    entry.status = 'expired';
    entry.error = 'Device login expired — start again';
  }

  if (entry.status === 'pending' && Date.now() >= entry.lastPoll + entry.intervalMs) {
    entry.lastPoll = Date.now();
    const url = `${entry.authEndpoint}/cli/device/token?client_id=${encodeURIComponent(entry.clientId)}&token=${encodeURIComponent(entry.deviceToken)}&code_verifier=${encodeURIComponent(entry.codeVerifier)}`;
    try {
      const payload = await authPost(url, AbortSignal.timeout(15_000));
      const data = dataOf(payload);
      const status = String(data.Status ?? data.status ?? '').toLowerCase();
      const errorCode = String(
        data.Code ?? data.code ?? data.error ?? payload.error ?? '',
      ).toLowerCase();
      if (status === 'complete' && isRecord(data.Credentials)) {
        await completeLogin(knex, config, entry, data.Credentials);
        entry.status = 'complete';
      } else if (status === 'slow_down' || errorCode === 'slow_down') {
        // RFC 8628: increase the polling interval by 5 seconds and keep waiting
        entry.intervalMs += 5000;
      } else if (status === 'expired' || status === 'expired_token') {
        entry.status = 'expired';
        entry.error = 'Device login expired — start again';
      } else if (status === 'denied' || status === 'access_denied') {
        entry.status = 'denied';
        entry.error = 'Login was denied';
      } else if (status !== 'pending' && status !== 'authorization_pending' && status !== '') {
        entry.status = 'error';
        entry.error = `Unexpected login status: ${status}`;
      }
    } catch (err) {
      const raw = err instanceof ProviderError ? err.raw : undefined;
      let isSlowDown = false;
      try {
        isSlowDown = raw !== undefined && JSON.stringify(raw).toLowerCase().includes('slow_down');
      } catch {
        isSlowDown = false;
      }
      if (isSlowDown) {
        entry.intervalMs += 5000;
      } else {
        entry.status = 'error';
        entry.error = err instanceof Error ? err.message : 'Device login failed';
      }
    }
  }

  return { status: entry.status, providerId: entry.resultProviderId, error: entry.error };
}
