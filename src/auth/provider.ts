// Sign-in with the OpenID Connect provider (Zoho): code flow with state, PKCE and a nonce.
import * as oidc from 'openid-client';

// One limit for all provider calls made while answering a request.
const LIMIT_MS = 7_000;

export interface Settings {
  appUrl: URL;
  issuer: URL;
  clientId: string;
  clientSecret: string;
  domain: string;
}

export interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
}

const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

/** Null when sign-in is not set up. Plain http is accepted for a provider on this computer only. */
export function settings(env: Record<string, string | undefined> = process.env): Settings | null {
  const { APP_URL, AUTH_CLIENT_ID, AUTH_CLIENT_SECRET, AUTH_EMAIL_DOMAIN, AUTH_ISSUER } = env;
  const appUrl = URL.parse(APP_URL ?? '');
  const issuer = URL.parse(AUTH_ISSUER || 'https://accounts.zoho.com');
  if (!appUrl || !issuer || !AUTH_CLIENT_ID || !AUTH_CLIENT_SECRET || !AUTH_EMAIL_DOMAIN) return null;
  if (!['http:', 'https:'].includes(appUrl.protocol)) return null;
  if (issuer.protocol !== 'https:' && !(issuer.protocol === 'http:' && isLocal(issuer))) return null;
  return {
    appUrl,
    issuer,
    clientId: AUTH_CLIENT_ID,
    clientSecret: AUTH_CLIENT_SECRET,
    domain: AUTH_EMAIL_DOMAIN.toLowerCase(),
  };
}

const redirectUri = (config: Settings) => new URL('/auth/callback', config.appUrl);

async function discover(config: Settings, onTokenResponse?: (response: Response) => Promise<void>) {
  const deadline = AbortSignal.timeout(LIMIT_MS);
  const limited: oidc.CustomFetch = async (url, options) => {
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const response = await fetch(url, { ...(options as RequestInit), signal });
    if (options.method === 'POST') await onTokenResponse?.(response.clone());
    return response;
  };
  return oidc.discovery(config.issuer, config.clientId, config.clientSecret, undefined, {
    [oidc.customFetch]: limited,
    execute: config.issuer.protocol === 'http:' ? [oidc.allowInsecureRequests] : [],
  });
}

/** Where to send the browser, and what to remember until it comes back. */
export async function startSignIn(config: Settings): Promise<{ url: URL; attempt: Attempt }> {
  const provider = await discover(config);
  if (!provider.serverMetadata().code_challenge_methods_supported?.includes('S256')) {
    throw new Error('The provider does not list PKCE with S256.');
  }
  const attempt = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
  const url = oidc.buildAuthorizationUrl(provider, {
    redirect_uri: redirectUri(config).href,
    scope: 'openid email',
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
    code_challenge_method: 'S256',
  });
  return { url, attempt };
}

/** True only for an ID token that has no nonce claim at all. */
async function lacksNonce(response: Response): Promise<boolean> {
  try {
    const { id_token } = (await response.json()) as { id_token: string };
    const claims: unknown = JSON.parse(Buffer.from(id_token.split('.')[1]!, 'base64url').toString());
    return typeof claims === 'object' && claims !== null && !('nonce' in claims);
  } catch {
    return false; // the library's own checks refuse the response
  }
}

/** Exchanges the code, once, and returns the checked ID token claims. */
export async function finishSignIn(config: Settings, query: string, attempt: Attempt) {
  const checks: oidc.AuthorizationCodeGrantChecks = {
    expectedState: attempt.state,
    expectedNonce: attempt.nonce,
    pkceCodeVerifier: attempt.verifier,
    idTokenExpected: true,
  };
  // Zoho may leave the nonce out, which the library refuses when it expects one. State and PKCE still
  // tie the code to this browser and attempt, so only an absent nonce is let through: a different one
  // is refused. The library reads `checks` after the response arrives; if that ever changes, a missing
  // nonce is refused.
  let nonceAbsent = false;
  const provider = await discover(config, async (response) => {
    if (await lacksNonce(response)) {
      delete checks.expectedNonce;
      nonceAbsent = true;
    }
  });
  const callback = redirectUri(config);
  callback.search = query;
  const tokens = await oidc.authorizationCodeGrant(provider, callback, checks);
  if (nonceAbsent) console.warn('sign-in: the ID token had no nonce; accepted on state and PKCE');
  return tokens.claims()!;
}

/** A fixed code for the log. Provider messages may hold personal data or secrets, so none are logged. */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : 'unknown';
}
