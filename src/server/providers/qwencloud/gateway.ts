import { ProviderError } from '../../errors.js';

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface QwenCloudEndpoints {
  authEndpoint: string;
  apiEndpoint: string;
  csDataEndpoint: string;
}

export const DEFAULT_ENDPOINTS: QwenCloudEndpoints = {
  authEndpoint: 'https://t.qwencloud.com',
  apiEndpoint: 'https://cli.qwencloud.com',
  csDataEndpoint: 'https://ap-southeast-1-cs-data.qwencloud.com',
};

export const CS_DATA_AUTH_ERROR = 'BailianGateway.Login.NotLogined';

export class CsDataAuthError extends ProviderError {
  constructor(raw?: unknown) {
    super(401, 'QwenCloud gateway session expired', raw);
    this.name = 'CsDataAuthError';
  }
}

const SUCCESS_CODES = new Set<unknown>([200, '200', 0, '0', 'SUCCESS']);

function gatewayErrorMessage(payload: unknown): string {
  if (isRecord(payload)) {
    const code = typeof payload.errorCode === 'string' ? payload.errorCode : null;
    for (const key of ['errorMsg', 'message', 'Message', 'msg', 'errorMessage']) {
      if (typeof payload[key] === 'string') {
        const msg = payload[key] as string;
        return code && msg !== code ? `: ${code} (${msg})` : `: ${msg}`;
      }
    }
    if (code) return `: ${code}`;
    if (isRecord(payload.error) && typeof payload.error.message === 'string') {
      return `: ${payload.error.message}`;
    }
  }
  return '';
}

function errorCodeOf(payload: unknown): string | undefined {
  if (isRecord(payload) && typeof payload.errorCode === 'string') return payload.errorCode;
  return undefined;
}

async function postJson(url: string, bearer: string | null, body: unknown, signal: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new ProviderError(
      502,
      `Failed to reach QwenCloud API: ${err instanceof Error ? err.message : 'network error'}`,
    );
  }
  const text = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { nonJsonResponse: text.slice(0, 2000) };
  }
  return { status: res.status, payload };
}

/** Flat OpenAPI-style gateway: POST /data/v2/api.json with product/action/params. */
export async function flatGatewayCall(
  apiEndpoint: string,
  accessToken: string,
  product: string,
  action: string,
  opts: { version?: string; params?: Record<string, unknown>; signal: AbortSignal },
): Promise<Rec> {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(opts.params ?? {})) {
    params[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  const { status, payload } = await postJson(
    `${apiEndpoint}/data/v2/api.json`,
    accessToken,
    {
      product,
      action,
      ...(opts.version ? { version: opts.version } : {}),
      region: 'ap-southeast-1',
      params,
    },
    opts.signal,
  );
  if (status === 401 || status === 403) {
    throw new ProviderError(
      401,
      'QwenCloud authentication failed — token expired or invalid; reconnect or replace the token',
      payload,
    );
  }
  if (status !== 200) {
    throw new ProviderError(
      502,
      `QwenCloud API returned HTTP ${status}${gatewayErrorMessage(payload)}`,
      payload,
    );
  }
  if (isRecord(payload) && payload.code !== undefined && !SUCCESS_CODES.has(payload.code)) {
    throw new ProviderError(
      502,
      `QwenCloud gateway error ${String(payload.code)}${gatewayErrorMessage(payload)}`,
      payload,
    );
  }
  if (isRecord(payload) && isRecord(payload.data)) return payload.data;
  if (isRecord(payload)) return payload;
  throw new ProviderError(502, 'Unrecognized QwenCloud gateway response', payload);
}

function containsAuthError(payload: unknown): boolean {
  try {
    return JSON.stringify(payload).includes(CS_DATA_AUTH_ERROR);
  } catch {
    return false;
  }
}

/**
 * cs-data gateway: form-encoded POST with layered envelope; returns the innermost
 * data, or null when the call succeeded but carries no data (e.g. "no subscription").
 */
export async function csDataCall(
  csDataEndpoint: string,
  cliAccessToken: string,
  api: string,
  data: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Rec | null> {
  const url = `${csDataEndpoint}/cli/api.json?action=IntlBroadScopeAspnGateway&product=sfm_bailian&api=${encodeURIComponent(api)}`;
  const params = {
    Api: api,
    V: '1.0',
    Data: {
      ...data,
      cornerstoneParam: {
        protocol: 'V2',
        console: 'ONE_CONSOLE',
        xsp_lang: 'en-US',
        productCode: 'p_efm',
        switchUserType: 3,
        consoleSite: 'QWENCLOUD',
      },
    },
  };
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cliAccessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({ params: JSON.stringify(params), region: 'ap-southeast-1' }),
      signal,
    });
  } catch (err) {
    throw new ProviderError(
      502,
      `Failed to reach QwenCloud API: ${err instanceof Error ? err.message : 'network error'}`,
    );
  }
  const text = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { nonJsonResponse: text.slice(0, 2000) };
  }

  if (containsAuthError(payload)) throw new CsDataAuthError(payload);
  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(
      401,
      'QwenCloud authentication failed — token expired or invalid; reconnect or replace the token',
      payload,
    );
  }
  if (res.status !== 200) {
    throw new ProviderError(
      502,
      `QwenCloud API returned HTTP ${res.status}${gatewayErrorMessage(payload)}`,
      payload,
    );
  }

  // outer {code:'200', successResponse, data:{success, DataV2:{ret, data:{code:'SUCCESS', data}}}}
  const outer = isRecord(payload) ? payload : {};
  if (outer.code !== undefined && !SUCCESS_CODES.has(outer.code)) {
    throw new ProviderError(
      502,
      `QwenCloud gateway error ${String(outer.code)}${gatewayErrorMessage(payload)}`,
      payload,
    );
  }
  const level1 = isRecord(outer.data) ? outer.data : outer;
  if (level1.success === false) {
    const err = new ProviderError(
      502,
      `QwenCloud API call failed${gatewayErrorMessage(level1)}`,
      payload,
    );
    err.code = errorCodeOf(level1);
    throw err;
  }
  const dataV2 = isRecord(level1.DataV2) ? level1.DataV2 : level1;
  const ret = dataV2.ret;
  if (Array.isArray(ret) && typeof ret[0] === 'string' && !ret[0].startsWith('SUCCESS')) {
    throw new ProviderError(502, `QwenCloud gateway failure: ${ret[0]}`, payload);
  }
  const inner = isRecord(dataV2.data) ? dataV2.data : dataV2;
  if (inner.code !== undefined && inner.code !== 'SUCCESS' && !SUCCESS_CODES.has(inner.code)) {
    throw new ProviderError(
      502,
      `QwenCloud API error ${String(inner.code)}${gatewayErrorMessage(inner)}`,
      payload,
    );
  }
  if (inner.success === false) {
    const err = new ProviderError(
      502,
      `QwenCloud API call failed${gatewayErrorMessage(inner)}`,
      payload,
    );
    err.code = errorCodeOf(inner) ?? errorCodeOf(level1);
    throw err;
  }
  if (inner.data === undefined || inner.data === null) {
    // SUCCESS with no data is a valid "none" answer (e.g. no individual subscription)
    return null;
  }
  if (!isRecord(inner.data)) {
    throw new ProviderError(502, 'Unrecognized QwenCloud usage payload', payload);
  }
  return inner.data;
}

function findCliAccessToken(rec: Rec): string | null {
  const candidates = [rec.cliAccessToken, rec.Data, rec.data];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    if (isRecord(candidate) && typeof candidate.cliAccessToken === 'string') {
      return candidate.cliAccessToken;
    }
  }
  return null;
}

interface DerivedEntry {
  token: string;
  credentialVersion: string;
}

const derivedCache = new Map<string, DerivedEntry>();

export function invalidateDerivedToken(credentialId: string): void {
  derivedCache.delete(credentialId);
}

/** Derive (and cache) the cs-data cliAccessToken from the root OAuth token. */
export async function getCliAccessToken(opts: {
  credentialId: string;
  credentialVersion: string;
  accessToken: string;
  apiEndpoint: string;
  signal: AbortSignal;
}): Promise<string> {
  const cached = derivedCache.get(opts.credentialId);
  if (cached && cached.credentialVersion === opts.credentialVersion) return cached.token;
  const data = await flatGatewayCall(
    opts.apiEndpoint,
    opts.accessToken,
    'ModelStudioRegional',
    'GenerateCLIAccessToken',
    { version: '2026-02-10', signal: opts.signal },
  );
  const token = findCliAccessToken(data);
  if (!token) {
    throw new ProviderError(502, 'QwenCloud did not return a cliAccessToken', data);
  }
  derivedCache.set(opts.credentialId, { token, credentialVersion: opts.credentialVersion });
  return token;
}
