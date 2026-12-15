import * as oidc from 'openid-client';
import type { Role } from '../../shared/types.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../errors.js';

let configurationPromise: Promise<oidc.Configuration> | null = null;

export function getOidcConfiguration(config: AppConfig): Promise<oidc.Configuration> {
  if (!config.oidc.issuerUrl || !config.oidc.clientId || !config.oidc.clientSecret) {
    throw new AppError(500, 'OIDC is not configured');
  }
  if (!configurationPromise) {
    const issuer = new URL(config.oidc.issuerUrl);
    const options =
      issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined;
    configurationPromise = oidc.discovery(
      issuer,
      config.oidc.clientId,
      config.oidc.clientSecret,
      undefined,
      options,
    );
  }
  return configurationPromise;
}

export async function beginOidcLogin(
  config: AppConfig,
): Promise<{ redirectUrl: string; state: string; nonce: string; codeVerifier: string }> {
  const clientConfig = await getOidcConfiguration(config);
  const codeVerifier = oidc.randomPKCECodeVerifier();
  const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const redirectUrl = oidc.buildAuthorizationUrl(clientConfig, {
    redirect_uri: config.oidc.redirectUri,
    scope: config.oidc.scopes,
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return { redirectUrl: redirectUrl.href, state, nonce, codeVerifier };
}

export async function completeOidcLogin(
  config: AppConfig,
  currentUrl: URL,
  expected: { state: string; nonce: string; codeVerifier: string },
): Promise<Record<string, unknown>> {
  const clientConfig = await getOidcConfiguration(config);
  const tokens = await oidc.authorizationCodeGrant(
    clientConfig,
    currentUrl,
    {
      pkceCodeVerifier: expected.codeVerifier,
      expectedState: expected.state,
      expectedNonce: expected.nonce,
    },
    { redirect_uri: config.oidc.redirectUri },
  );
  const claims = tokens.claims();
  if (!claims?.sub) {
    throw new AppError(401, 'OIDC provider did not return a subject claim');
  }
  return claims as Record<string, unknown>;
}

export function mapOidcRole(
  claims: Record<string, unknown>,
  rolesClaim: string,
  roleMap: Record<string, string[]>,
): Role {
  const raw = claims[rolesClaim];
  const values: string[] = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === 'string')
    : typeof raw === 'string'
      ? [raw]
      : [];
  for (const role of ['admin', 'viewer'] as const) {
    const patterns = roleMap[role] ?? [];
    if (patterns.includes('*') || values.some((v) => patterns.includes(v))) {
      return role;
    }
  }
  return 'viewer';
}

export function extractOidcIdentity(
  claims: Record<string, unknown>,
  config: AppConfig,
): { username: string; email: string | null; displayName: string | null } {
  const sub = String(claims.sub);
  const pick = (claim: string): string | null => {
    const value = claims[claim];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  return {
    username: pick(config.oidc.usernameClaim) ?? sub,
    email: pick(config.oidc.emailClaim),
    displayName: pick(config.oidc.nameClaim),
  };
}
