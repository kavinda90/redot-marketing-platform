// Shared by the P-033 tests: a local OIDC provider that behaves like Zoho, a cookie-keeping browser and the built app.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { expect } from 'vitest';
import { cleanEnv, freePort, kill, sql, start, until, type Proc } from './P-001-helpers';
import type { Stack } from './P-002-helpers';

export const DOMAIN = 'redot.global';
export const CLIENT_ID = 'rmp-test-client';
export const CLIENT_SECRET = 'SENTINELclientsecret0123456789';

// ---------------------------------------------------------------- provider
export interface Account {
  sub: string;
  email?: string;
  email_verified?: unknown;
}

export interface Grant {
  /** Zoho's sample has no nonce, so absent is the default. 'echo' returns the one sent. */
  nonce?: 'echo' | { value: unknown };
  /** Replaces claims in the ID token. */
  claims?: Record<string, unknown>;
}

export type Fault = 'hang' | 'stall' | 'error' | 'garbage' | 'reset';

interface Code {
  account: Account;
  grant: Grant;
  challenge: string;
  nonce: string;
  redirectUri: string;
  used: boolean;
}

export async function fakeProvider() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const codes = new Map<string, Code>();
  const sockets = new Set<Socket>();
  const held: (() => void)[] = [];
  const state = {
    faults: {} as { discovery?: Fault; token?: Fault },
    challengeMethods: ['S256'] as string[],
    /** Token requests wait until this many have arrived, to make two callbacks truly race. */
    barrier: 0,
    requests: [] as string[],
    tokenCalls: 0,
    /** Exchanges that passed every check, including the PKCE verifier. */
    granted: 0,
    /** Every code, access token and ID token handed out, to look for in logs. */
    secrets: [] as string[],
  };
  let issuer = '';

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const broken = (res: ServerResponse, fault: Fault) => {
    if (fault === 'error') json(res, 500, { error: 'server_error' });
    if (fault === 'garbage') res.writeHead(200, { 'content-type': 'application/json' }).end('<html>not json');
    if (fault === 'reset') res.socket?.destroy();
    if (fault === 'stall') res.writeHead(200, { 'content-type': 'application/json' }).write('{"');
  };
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const idToken = (claims: Record<string, unknown>) => {
    const data = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}`;
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
  };

  async function token(req: IncomingMessage, res: ServerResponse) {
    let body = '';
    for await (const chunk of req) body += chunk;
    state.tokenCalls += 1;
    if (state.faults.token) return broken(res, state.faults.token);
    if (state.barrier) {
      await new Promise<void>((resolve) => {
        held.push(resolve);
        const release = () => {
          for (const go of held.splice(0)) go();
        };
        if (held.length >= state.barrier) release();
        else setTimeout(release, 3_000);
      });
    }
    const form = new URLSearchParams(body);
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const [id, secret] = basic
      ? Buffer.from(basic, 'base64').toString().split(':').map((part) => decodeURIComponent(part.replace(/\+/g, ' ')))
      : [form.get('client_id'), form.get('client_secret')];
    if (id !== CLIENT_ID || secret !== CLIENT_SECRET) return json(res, 401, { error: 'invalid_client' });
    const code = codes.get(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    if (
      !code || code.used || form.get('grant_type') !== 'authorization_code' ||
      form.get('redirect_uri') !== code.redirectUri ||
      createHash('sha256').update(verifier).digest('base64url') !== code.challenge
    ) {
      return json(res, 400, { error: 'invalid_grant' });
    }
    code.used = true;
    state.granted += 1;
    const now = Math.floor(Date.now() / 1000);
    const nonce = code.grant.nonce === 'echo' ? { nonce: code.nonce } : code.grant.nonce ? { nonce: code.grant.nonce.value } : {};
    const access = `SENTINELaccess${randomBytes(12).toString('hex')}`;
    const jwt = idToken({ iss: issuer, aud: CLIENT_ID, iat: now, exp: now + 600, ...code.account, ...nonce, ...code.grant.claims });
    state.secrets.push(access, jwt, verifier);
    json(res, 200, { access_token: access, token_type: 'Bearer', expires_in: 600, id_token: jwt });
  }

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    state.requests.push(path);
    if (path === '/.well-known/openid-configuration') {
      if (state.faults.discovery) return broken(res, state.faults.discovery);
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/oauth/v2/auth`,
        token_endpoint: `${issuer}/oauth/v2/token`,
        jwks_uri: `${issuer}/oauth/v2/keys`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        claims_supported: ['aud', 'email', 'email_verified', 'exp', 'iat', 'iss', 'sub'],
        code_challenge_methods_supported: state.challengeMethods,
      });
    }
    if (path === '/oauth/v2/keys') {
      return json(res, 200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    }
    if (path === '/oauth/v2/token') return void token(req, res);
    json(res, 404, {});
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return Object.assign(state, {
    issuer,
    /** The person approves at the provider: returns the path and query the browser is sent back to. */
    authorize(location: string, account: Account, grant: Grant = {}) {
      const url = new URL(location);
      expect(url.origin + url.pathname).toBe(`${issuer}/oauth/v2/auth`);
      const q = url.searchParams;
      expect(q.get('response_type')).toBe('code');
      expect(q.get('client_id')).toBe(CLIENT_ID);
      expect((q.get('scope') ?? '').split(' ').sort()).toEqual(['email', 'openid']);
      expect(q.get('code_challenge_method')).toBe('S256');
      expect(q.get('code_challenge') ?? '').toMatch(/^[\w-]{43}$/);
      expect(q.get('state') ?? '', 'state').not.toBe('');
      expect(q.get('nonce') ?? '', 'a nonce is always sent').not.toBe('');
      const code = `SENTINELcode${randomBytes(12).toString('hex')}`;
      const redirectUri = q.get('redirect_uri')!;
      codes.set(code, { account, grant, challenge: q.get('code_challenge')!, nonce: q.get('nonce')!, redirectUri, used: false });
      state.secrets.push(code);
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state')!);
      return back.pathname + back.search;
    },
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  });
}
export type Provider = Awaited<ReturnType<typeof fakeProvider>>;

// ---------------------------------------------------------------- app
export interface App {
  port: number;
  url: string;
  proc: Proc;
}

/** The built app with sign-in pointed at the fake provider. `extra` overrides any variable. */
export async function staffApp(stack: Stack, issuer: string, extra: Record<string, string> = {}): Promise<App> {
  const port = await freePort();
  const env = {
    ...stack.env,
    APP_URL: `http://127.0.0.1:${port}`,
    AUTH_CLIENT_ID: CLIENT_ID,
    AUTH_CLIENT_SECRET: CLIENT_SECRET,
    AUTH_EMAIL_DOMAIN: DOMAIN,
    AUTH_ISSUER: issuer,
    PORT: String(port),
    ...extra,
  };
  const proc = start('npm', ['start'], cleanEnv(env));
  await until('the app to listen', 30_000, () => {
    if (proc.child.exitCode !== null) throw new Error(`npm start exited:\n${proc.output()}`);
    return new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
  });
  return { port, url: env.APP_URL || `http://127.0.0.1:${port}`, proc };
}
export const stopApp = (app?: App) => (app ? kill(app.proc) : undefined);

// ---------------------------------------------------------------- browser
export interface Reply {
  status: number;
  location: string;
  cookies: string[];
  html: string;
  text: string;
}

const textOf = (html: string) =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

export class Browser {
  jar = new Map<string, string>();
  constructor(public app: App, jar?: Map<string, string>) {
    if (jar) this.jar = new Map(jar);
  }

  send(path: string, method = 'GET', headers: Record<string, string> = {}): Promise<Reply> {
    const cookie = [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    return new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: this.app.port, path, method, headers: { ...(cookie ? { cookie } : {}), ...headers } },
        (res) => {
          let html = '';
          res.on('data', (chunk) => (html += chunk));
          res.on('end', () => {
            const cookies = res.headers['set-cookie'] ?? [];
            for (const line of cookies) this.take(line);
            resolve({ status: res.statusCode!, location: res.headers.location ?? '', cookies, html, text: textOf(html) });
          });
        },
      );
      req.setTimeout(20_000, () => req.destroy(new Error(`${method} ${path} did not answer within 20 s`)));
      req.on('error', reject);
      req.end();
    });
  }

  private take(line: string) {
    const [pair = ''] = line.split(';');
    const at = pair.indexOf('=');
    const name = pair.slice(0, at);
    if (isLive(line)) this.jar.set(name, pair.slice(at + 1));
    else this.jar.delete(name);
  }

  /** Follows redirects that stay on the app, to read the page the person ends up on. */
  async follow(reply: Reply): Promise<Reply> {
    for (let i = 0; i < 5 && reply.status >= 300 && reply.status < 400; i += 1) {
      const next = new URL(reply.location, this.app.url);
      if (next.origin !== new URL(this.app.url).origin) break;
      reply = await this.send(next.pathname + next.search);
    }
    return reply;
  }

  /** Presses "sign in". The reply should send the browser to the provider. */
  async begin(headers: Record<string, string> = {}) {
    const reply = await this.send('/auth/start', 'GET', headers);
    if (reply.status !== 405) return reply;
    return this.send('/auth/start', 'POST', { origin: new URL(this.app.url).origin, ...headers });
  }

  /** Start, approve at the provider, then come back. `session` holds the cookies the callback set. */
  async signIn(provider: Provider, account: Account, grant: Grant = {}) {
    const started = await this.begin();
    expect(started.location, `/auth/start should redirect to the provider (status ${started.status})`).toContain(provider.issuer);
    const back = provider.authorize(started.location, account, grant);
    return this.finish(back);
  }

  async finish(back: string, headers: Record<string, string> = {}) {
    const callback = await this.send(back, 'GET', headers);
    // A token is long; this leaves out any short cookie that only carries a page message.
    const session = callback.cookies.filter((line) => isLive(line) && tokenIn(line).length >= 32);
    const page = await this.follow(callback);
    return { callback, page, session };
  }
}

/** True for a Set-Cookie line that stores a value, false for one that clears it. */
export function isLive(line: string) {
  const value = /^[^=]+=([^;]*)/.exec(line)?.[1] ?? '';
  const age = /;\s*max-age=(-?\d+)/i.exec(line)?.[1];
  const expires = /;\s*expires=([^;]+)/i.exec(line)?.[1];
  if (value === '' || value === '""') return false;
  if (age !== undefined) return Number(age) > 0;
  return !expires || Date.parse(expires) > Date.now();
}

export const tokenIn = (line: string) => decodeURIComponent(/^[^=]+=([^;]*)/.exec(line)![1]!);

// ---------------------------------------------------------------- people and sessions
export interface Person {
  id: string;
  email: string;
  name: string;
  role: string;
  account: Account;
}

export async function addPerson(owner: string, role = 'viewer', options: { email?: string; active?: boolean } = {}): Promise<Person> {
  const tag = randomBytes(5).toString('hex');
  const email = options.email ?? `staff-${tag}@${DOMAIN}`;
  const name = `Person${tag}`;
  const id = await sql(
    owner,
    `with added as (insert into users (email, name, role, active) values ('${email}', '${name}', '${role}', ${options.active ?? true}) returning id)
     select id from added`,
  );
  return { id, email, name, role, account: { sub: `SENTINELsub${tag}`, email, email_verified: true } };
}

export const sessionCount = async (owner: string, id?: string) =>
  Number(await sql(owner, `select count(*) from sessions${id ? ` where user_id = '${id}'` : ''}`));

export const linkOf = (owner: string, id: string) =>
  sql(owner, `select coalesce(auth_issuer, '-') || ' ' || coalesce(auth_subject, '-') from users where id = '${id}'`);

/** Signs a new browser in and returns it with its session token. */
export async function signedIn(app: App, provider: Provider, person: Person) {
  const browser = new Browser(app);
  const { session, page } = await browser.signIn(provider, person.account);
  expect(session, `expected one session cookie; the page said: ${page.text}`).toHaveLength(1);
  return { browser, token: tokenIn(session[0]!), cookie: session[0]! };
}

export async function expectHome(browser: Browser, person: { name: string; role: string }) {
  const page = await browser.send('/');
  expect(page.status, page.text).toBe(200);
  expect(page.text).toContain(person.name);
  expect(page.text.toLowerCase()).toContain(person.role);
}

export async function expectSignedOut(browser: Browser, person: { name: string }) {
  const page = await browser.send('/');
  expect(page.status, page.text).toBeGreaterThanOrEqual(300);
  expect(page.status).toBeLessThan(400);
  expect(new URL(page.location, browser.app.url).pathname).toBe('/sign-in');
  expect(page.html).not.toContain(person.name);
}
