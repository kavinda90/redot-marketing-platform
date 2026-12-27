// P-033 criteria 8-12: the role check, sessions ending, sign-out and what the database keeps.
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ROOT, SERVER_URL, cleanEnv, run, sql } from './P-001-helpers';
import { psql, setupStack, type Stack } from './P-002-helpers';
import { buildApp, closeApps } from './health-page';
import {
  Browser, addPerson, expectHome, expectSignedOut, fakeProvider, sessionCount, signedIn, staffApp, stopApp,
  type App, type Person, type Provider,
} from './P-033-helpers';

type Level = 'viewer' | 'approver' | 'owner';
type CheckRole = (token: string, minimum: Level) => Promise<unknown>;

let stack: Stack;
let provider: Provider;
let app: App;
const webUrl = process.env.WEB_DATABASE_URL;

beforeAll(async () => {
  await buildApp();
  stack = await setupStack('sessions');
  provider = await fakeProvider();
  app = await staffApp(stack, provider.issuer);
  process.env.WEB_DATABASE_URL = stack.urls.web;
}, 500_000);

afterAll(async () => {
  if (webUrl === undefined) delete process.env.WEB_DATABASE_URL;
  else process.env.WEB_DATABASE_URL = webUrl;
  await closeApps();
  await stopApp(app);
  provider?.close();
  await stack?.drop();
}, 60_000);

/** The one server-side role check, as pages use it. Loaded by path so this file type-checks before it exists. */
async function checkRole(token: string, minimum: Level) {
  const path = join(ROOT, 'src/auth/session.ts');
  const loaded = (await import(/* @vite-ignore */ path)) as { checkRole: CheckRole };
  return loaded.checkRole(token, minimum);
}

const newSession = async (role: Level = 'viewer') => {
  const who = await addPerson(stack.owner, role);
  return { who, ...(await signedIn(app, provider, who)) };
};

async function staff(...args: string[]) {
  const result = await run('npm', ['run', 'staff', '--', ...args], cleanEnv(stack.env));
  expect(result.code, result.output).toBe(0);
}

async function refused(token: string, browser: Browser, who: Person) {
  expect(await checkRole(token, 'viewer')).toBe('signed_out');
  await expectSignedOut(browser, who);
}

describe('criterion 8: the role check', () => {
  test.each<[Level, Level[], Level[]]>([
    ['viewer', ['viewer'], ['approver', 'owner']],
    ['approver', ['viewer', 'approver'], ['owner']],
    ['owner', ['viewer', 'approver', 'owner'], []],
  ])('criterion 8: an %s passes their level and below, and is refused above', async (role, allowed, higher) => {
    const { who, token } = await newSession(role);
    for (const level of allowed) expect(await checkRole(token, level), level).toMatchObject({ name: who.name, role });
    for (const level of higher) expect(await checkRole(token, level), level).toBe('forbidden');
  });

  test('criterion 8: a role change applies on the next request, both ways', async () => {
    const { who, token, browser } = await newSession('viewer');
    expect(await checkRole(token, 'owner')).toBe('forbidden');
    await staff('role', '--email', who.email, '--role', 'owner');
    expect(await checkRole(token, 'owner')).toMatchObject({ role: 'owner' });
    await expectHome(browser, { name: who.name, role: 'owner' });
    await sql(stack.owner, `update users set role = 'approver' where id = '${who.id}'`);
    expect(await checkRole(token, 'owner')).toBe('forbidden');
    await expectHome(browser, { name: who.name, role: 'approver' });
  }, 60_000);
});

describe('criterion 9: deactivating and unlinking', () => {
  test.each(['deactivate', 'unlink'])('criterion 9: %s ends every session of that person at once', async (command) => {
    const first = await newSession('owner');
    const second = await signedIn(app, provider, first.who);
    const bystander = await newSession();
    await staff(command, '--email', first.who.email);
    expect(await sessionCount(stack.owner, first.who.id)).toBe(0);
    await refused(first.token, first.browser, first.who);
    await refused(second.token, second.browser, first.who);
    await expectHome(bystander.browser, bystander.who);
  }, 60_000);

  test('criterion 9: reactivating does not revive a session', async () => {
    const { who, token, browser } = await newSession();
    await sql(stack.owner, `update users set active = false where id = '${who.id}'`);
    await sql(stack.owner, `update users set active = true where id = '${who.id}'`);
    await refused(token, browser, who);
    await staff('deactivate', '--email', who.email);
    await staff('activate', '--email', who.email);
    await refused(token, browser, who);
    await signedIn(app, provider, who);
  }, 60_000);
});

describe('criterion 10: sessions that are refused', () => {
  test('criterion 10: a session ends 12 hours after sign-in, and use does not extend it', async () => {
    const { who, browser } = await newSession();
    const times = () => sql(stack.owner, `select extract(epoch from expires_at - created_at), expires_at from sessions where user_id = '${who.id}'`);
    const before = await times();
    expect(Math.abs(Number(before.split('|')[0]) - 12 * 3600)).toBeLessThan(60);
    await expectHome(browser, who);
    expect(await times()).toBe(before);
  });

  test('criterion 10: an expired session is refused', async () => {
    const { who, token, browser } = await newSession();
    await sql(stack.owner, `update sessions set created_at = now() - interval '12 hours 1 minute', expires_at = now() - interval '1 second' where user_id = '${who.id}'`);
    await refused(token, browser, who);
  });

  test.each([
    ['random', () => randomBytes(32).toString('base64url')],
    ['empty', () => ''],
    ['huge', () => 'a'.repeat(6_000)],
    ['SQL-like', () => "'%20or%201=1--"],
  ])('criterion 10: a made-up token (%s) is refused', async (_what, make) => {
    const { who, browser, cookie } = await newSession();
    browser.jar.set(cookie.slice(0, cookie.indexOf('=')), make());
    await refused(make(), browser, who);
  });

  test('criterion 10: the stored hash is not itself a token', async () => {
    const { who } = await newSession();
    const hash = await sql(stack.owner, `select encode(token_hash, 'hex') from sessions where user_id = '${who.id}'`);
    expect(await checkRole(hash, 'viewer')).toBe('signed_out');
  });

  test('criterion 10: every session is refused while the database is down', async () => {
    const { who, token, browser } = await newSession('owner');
    await expectHome(browser, who);
    try {
      await sql(SERVER_URL, `alter database ${stack.dev} allow_connections false`);
      await sql(SERVER_URL, `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${stack.dev}'`);
      const page = await browser.send('/');
      expect(page.status).not.toBe(200);
      expect(page.html).not.toContain(who.name);
      // Refusing by throwing is as good as answering signed_out.
      const answer = await checkRole(token, 'viewer').catch(() => 'signed_out');
      expect(answer).toBe('signed_out');
    } finally {
      await sql(SERVER_URL, `alter database ${stack.dev} allow_connections true`);
    }
  }, 60_000);
});

describe('criterion 11: sign-out', () => {
  const origin = () => new URL(app.url).origin;

  test('criterion 11: POST from our own origin deletes the session, so a saved cookie stops working', async () => {
    const { who, token, browser } = await newSession();
    const other = await signedIn(app, provider, who);
    const saved = new Browser(app, browser.jar);
    const reply = await browser.send('/auth/sign-out', 'POST', { origin: origin() });
    expect(reply.status).toBeLessThan(400);
    expect(await sessionCount(stack.owner, who.id)).toBe(1);
    await refused(token, saved, who);
    await expectSignedOut(browser, who);
    await expectHome(other.browser, who);
    // Twice is harmless.
    expect((await saved.send('/auth/sign-out', 'POST', { origin: origin() })).status).toBeLessThan(500);
  });

  test.each<[string, string, () => Record<string, string>]>([
    ['a GET', 'GET', () => ({ origin: origin() })],
    ['a POST with no Origin', 'POST', () => ({})],
    ['a POST from another site', 'POST', () => ({ origin: 'https://evil.test' })],
    ['a POST with Origin null', 'POST', () => ({ origin: 'null' })],
    ['a POST from a look-alike origin', 'POST', () => ({ origin: `${origin()}.evil.test` })],
    ['a POST whose Origin and Host agree on another site', 'POST', () => ({ origin: 'http://evil.test', host: 'evil.test' })],
  ])('criterion 11: %s does not sign out', async (_what, method, headers) => {
    const { who, browser } = await newSession();
    const reply = await browser.send('/auth/sign-out', method, headers());
    expect(reply.status).not.toBe(404);
    expect(await sessionCount(stack.owner, who.id)).toBe(1);
    await expectHome(browser, who);
  });
});

describe('criterion 12: what the database keeps', () => {
  test('criterion 12: sessions holds a SHA-256 hash of the token and never the token', async () => {
    const { who, token } = await newSession();
    const hash = await sql(stack.owner, `select encode(token_hash, 'hex') from sessions where user_id = '${who.id}'`);
    const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
    expect([sha(token), sha(Buffer.from(token, 'base64url')), sha(Buffer.from(token, 'hex'))]).toContain(hash);
    const row = await sql(stack.owner, `select to_jsonb(s)::text from sessions s where user_id = '${who.id}'`);
    expect(row).not.toContain(token);
    expect(row).not.toContain(Buffer.from(token).toString('hex'));
  });

  test.each(['agent', 'executor', 'queue'] as const)('criterion 12: the %s connection cannot read or write sessions', async (part) => {
    const { who } = await newSession();
    for (const command of [
      'select * from public.sessions',
      `insert into public.sessions (token_hash, user_id, expires_at) values (sha256('x'), '${who.id}', now() + interval '1 hour')`,
      "update public.sessions set expires_at = now() + interval '1 year'",
      'delete from public.sessions',
    ]) {
      for (const prefix of [[], ['reset role']]) {
        const result = await psql(stack.urls[part], [...prefix, command]);
        expect(result.code, `${command}\n${result.output}`).not.toBe(0);
        expect(result.output).toMatch(/permission denied for table sessions/);
      }
    }
    expect(await sessionCount(stack.owner, who.id)).toBe(1);
  });

  test('criterion 12: the web connection reads sessions but cannot change one', async () => {
    expect((await psql(stack.urls.web, ['select count(*) from sessions'])).code).toBe(0);
    const update = await psql(stack.urls.web, ["update sessions set expires_at = now() + interval '1 year'"]);
    expect(update.output).toMatch(/permission denied for table sessions/);
  });
});
