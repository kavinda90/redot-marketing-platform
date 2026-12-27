// P-033 criteria 1-7 and 13: signing in, over HTTP, against the built app and a fake provider that behaves like Zoho.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { buildApp, closeApps } from './health-page';
import {
  Browser, CLIENT_SECRET, DOMAIN, addPerson, expectHome, expectSignedOut, fakeProvider, linkOf, sessionCount,
  signedIn, staffApp, stopApp, tokenIn, type Account, type App, type Fault, type Grant, type Provider,
} from './P-033-helpers';

let stack: Stack;
let provider: Provider;
let app: App;
const extraProviders: Provider[] = [];

beforeAll(async () => {
  await buildApp();
  stack = await setupStack('signin');
  provider = await fakeProvider();
  app = await staffApp(stack, provider.issuer);
}, 500_000);

afterEach(() => {
  if (!provider) return;
  provider.faults = {};
  provider.barrier = 0;
});

afterAll(async () => {
  await closeApps();
  await stopApp(app);
  provider?.close();
  for (const other of extraProviders) other.close();
  await stack?.drop();
}, 60_000);

const person = (role = 'viewer', options = {}) => addPerson(stack.owner, role, options);
const users = () => sql(stack.owner, 'select count(*) from users');
const lines = () => app.proc.output().split('\n').filter((line) => line.trim());

/** A sign-in that must not create a session. Returns the page the person saw. */
async function refusedSignIn(account: Account, grant: Grant = {}, on: App = app) {
  const before = await sessionCount(stack.owner);
  const people = await users();
  const browser = new Browser(on);
  const { session, page } = await browser.signIn(provider, account, grant);
  expect(session, `no session cookie, but the page said: ${page.text}`).toEqual([]);
  expect(await sessionCount(stack.owner)).toBe(before);
  expect(await users()).toBe(people);
  expect((await browser.send('/')).status).not.toBe(200);
  return page;
}

async function otherApp(setup: (other: Provider) => void, extra: Record<string, string> = {}) {
  const other = await fakeProvider();
  extraProviders.push(other);
  setup(other);
  return { other, app: await staffApp(stack, other.issuer, extra) };
}

describe('criterion 1: signed out', () => {
  test('criterion 1: / redirects to /sign-in', async () => {
    await expectSignedOut(new Browser(app), { name: 'Person' });
    const page = await new Browser(app).send('/sign-in');
    expect(page.status).toBe(200);
    expect(page.text).not.toMatch(/not set up/i);
  });

  test.each([
    ['no sign-in variables', { APP_URL: '', AUTH_CLIENT_ID: '', AUTH_CLIENT_SECRET: '', AUTH_EMAIL_DOMAIN: '' }],
    ['no allowed domain, which has no default', { AUTH_EMAIL_DOMAIN: '' }],
  ])('criterion 1: with %s, /health works and /sign-in says sign-in is not set up', async (_what, extra) => {
    const bare = await staffApp(stack, 'http://127.0.0.1:9', extra);
    try {
      const browser = new Browser(bare);
      const health = await browser.send('/health');
      expect(health.status).toBe(200);
      expect(health.text).toMatch(/Database\W+ok/);
      const page = await browser.send('/sign-in');
      expect(page.status).toBe(200);
      expect(page.text).toMatch(/not set up/i);
      expect((await browser.begin()).cookies.filter((c) => /session/i.test(c))).toEqual([]);
    } finally {
      await stopApp(bare);
    }
  }, 60_000);
});

describe('criterion 2: an active person signs in', () => {
  test.each(['owner', 'approver', 'viewer'])('criterion 2: an %s sees their name and role on /', async (role) => {
    const who = await person(role);
    const { browser } = await signedIn(app, provider, who);
    await expectHome(browser, who);
    expect(await sessionCount(stack.owner, who.id)).toBe(1);
  });

  test('criterion 2: capital letters in the provider email do not matter', async () => {
    const who = await person('viewer', { email: `mixed.case@${DOMAIN}` });
    const { browser } = await signedIn(app, provider, { ...who, account: { ...who.account, email: 'Mixed.Case@Redot.GLOBAL' } });
    await expectHome(browser, who);
  });
});

test('criterion 3: every refusal shows one identical "no access" page, with no session and no new user', async () => {
  const known = await person('owner');
  const gone = await person('approver', { active: false });
  const linked = await person('viewer');
  await signedIn(app, provider, linked);
  const cases: [string, Account][] = [
    ['unknown email', { sub: 'SENTINELsub-unknown', email: `nobody@${DOMAIN}`, email_verified: true }],
    ['no email', { sub: 'SENTINELsub-none', email_verified: true }],
    ['email_verified missing', { sub: known.account.sub, email: known.email }],
    ['email_verified false', { ...known.account, email_verified: false }],
    ['email_verified the text "true"', { ...known.account, email_verified: 'true' }],
    ['email_verified 1', { ...known.account, email_verified: 1 }],
    ['inactive person', gone.account],
    ['wrong account', { ...linked.account, sub: 'another-account' }],
  ];
  // Each of these is in users and active, so only the domain can refuse them.
  for (const domain of [`sub.${DOMAIN}`, `not${DOMAIN}`, `${DOMAIN}.evil.test`, 'gmail.com']) {
    cases.push([domain, (await person('owner', { email: `outsider@${domain}` })).account]);
  }
  const pages = new Map<string, string>();
  for (const [what, account] of cases) {
    const page = await refusedSignIn(account);
    expect(page.text, what).toMatch(/no access/i);
    for (const value of [account.email, account.sub]) if (value) expect(page.html, what).not.toContain(value);
    pages.set(what, page.text);
  }
  expect(new Set(pages.values()).size, JSON.stringify([...pages], null, 1)).toBe(1);
  expect(await linkOf(stack.owner, known.id)).toBe('- -');
  expect(await linkOf(stack.owner, gone.id)).toBe('- -');
}, 90_000);

describe('criterion 4: the account link', () => {
  test('criterion 4: the first sign-in saves issuer and sub, and the same account keeps working', async () => {
    const who = await person();
    await signedIn(app, provider, who);
    expect(await linkOf(stack.owner, who.id)).toBe(`${provider.issuer} ${who.account.sub}`);
    await signedIn(app, provider, who);
  });

  test('criterion 4: a different sub is refused and the link is unchanged', async () => {
    const who = await person();
    await signedIn(app, provider, who);
    const page = await refusedSignIn({ ...who.account, sub: 'a-later-account' });
    expect(page.text).toMatch(/no access/i);
    expect(await linkOf(stack.owner, who.id)).toBe(`${provider.issuer} ${who.account.sub}`);
  });

  test('criterion 4: a different issuer is refused', async () => {
    const who = await person();
    await sql(stack.owner, `update users set auth_issuer = 'https://accounts.zoho.eu', auth_subject = '${who.account.sub}' where id = '${who.id}'`);
    expect((await refusedSignIn(who.account)).text).toMatch(/no access/i);
  });

  test('criterion 4: a sub already linked to someone else is refused', async () => {
    const first = await person();
    const second = await person('owner');
    await signedIn(app, provider, first);
    const page = await refusedSignIn({ ...second.account, sub: first.account.sub });
    expect(page.text).toMatch(/no access/i);
    expect(await linkOf(stack.owner, second.id)).toBe('- -');
  });

  test('criterion 4: the database refuses to replace a link that was not cleared first', async () => {
    const who = await person();
    await signedIn(app, provider, who);
    await expect(sql(stack.owner, `update users set auth_subject = 'swapped' where id = '${who.id}'`)).rejects.toThrow(/ERROR/);
    expect(await linkOf(stack.owner, who.id)).toBe(`${provider.issuer} ${who.account.sub}`);
  });

  test('criterion 4: two different accounts racing for a first sign-in: only one gets in', async () => {
    for (let round = 0; round < 3; round += 1) {
      const who = await person();
      const attempts = [];
      for (const sub of [`race-a-${round}`, `race-b-${round}`]) {
        const browser = new Browser(app);
        const started = await browser.begin();
        attempts.push({ sub, browser, back: provider.authorize(started.location, { ...who.account, sub }) });
      }
      provider.barrier = 2;
      const done = await Promise.all(attempts.map(async (a) => ({ sub: a.sub, ...(await a.browser.finish(a.back)) })));
      const winners = done.filter((d) => d.session.length);
      expect(winners.map((w) => w.sub), done.map((d) => d.page.text).join(' | ')).toHaveLength(1);
      expect(await sessionCount(stack.owner, who.id)).toBe(1);
      expect(await linkOf(stack.owner, who.id)).toBe(`${provider.issuer} ${winners[0]!.sub}`);
    }
  }, 60_000);
});

describe('criterion 5: state, the attempt cookie and PKCE', () => {
  async function attempt() {
    const who = await person();
    const browser = new Browser(app);
    const started = await browser.begin();
    const back = provider.authorize(started.location, who.account);
    return { who, browser, back, attemptJar: new Map(browser.jar) };
  }
  const changed = (back: string, edit: (q: URLSearchParams) => void) => {
    const url = new URL(back, 'http://x');
    edit(url.searchParams);
    return url.pathname + url.search;
  };

  test.each<[string, (q: URLSearchParams) => void]>([
    ['a missing state', (q) => q.delete('state')],
    ['an empty state', (q) => q.set('state', '')],
    ['a wrong state', (q) => q.set('state', 'wrong')],
    ['a huge state', (q) => q.set('state', 'a'.repeat(6_000))],
    ['no code', (q) => q.delete('code')],
    ['an error from the provider', (q) => { q.delete('code'); q.set('error', 'access_denied'); }],
  ])('criterion 5: %s creates no session', async (_what, edit) => {
    const { who, browser, back } = await attempt();
    const { session, page } = await browser.finish(changed(back, edit));
    expect(session).toEqual([]);
    expect(page.status).toBeLessThan(500);
    expect(await sessionCount(stack.owner, who.id)).toBe(0);
  });

  test('criterion 5: no attempt cookie creates no session', async () => {
    const { who, back } = await attempt();
    const { session } = await new Browser(app).finish(back);
    expect(session).toEqual([]);
    expect(await sessionCount(stack.owner, who.id)).toBe(0);
  });

  test("criterion 5: another browser's attempt cookie creates no session", async () => {
    const mine = await attempt();
    const theirs = await attempt();
    const { session } = await mine.browser.finish(theirs.back);
    expect(session).toEqual([]);
    expect(await sessionCount(stack.owner, theirs.who.id)).toBe(0);
  });

  test('criterion 5: repeating a used callback creates no second session, even with the old cookie', async () => {
    const { who, browser, back, attemptJar } = await attempt();
    const before = provider.granted;
    expect((await browser.finish(back)).session).toHaveLength(1);
    expect(provider.granted, 'the provider got the verifier that matches the challenge').toBe(before + 1);
    expect((await browser.finish(back)).session).toEqual([]);
    expect((await new Browser(app, attemptJar).finish(back)).session).toEqual([]);
    expect(await sessionCount(stack.owner, who.id)).toBe(1);
  });

  test('criterion 5: the same callback sent twice at once creates one session', async () => {
    const { who, browser, back, attemptJar } = await attempt();
    const twice = await Promise.all([browser.finish(back), new Browser(app, attemptJar).finish(back)]);
    expect(twice.flatMap((t) => t.session)).toHaveLength(1);
    expect(await sessionCount(stack.owner, who.id)).toBe(1);
  });

  test('criterion 5: a server address in the callback URL is ignored', async () => {
    const elsewhere = await fakeProvider();
    extraProviders.push(elsewhere);
    const { browser, back } = await attempt();
    const { session } = await browser.finish(`${back}&accounts-server=${encodeURIComponent(elsewhere.issuer)}&location=eu`);
    expect(session).toHaveLength(1);
    expect(elsewhere.requests).toEqual([]);
  });

  test('criterion 5: sign-in does not start when discovery does not list S256', async () => {
    const plain = await otherApp((p) => (p.challengeMethods = ['plain']));
    try {
      const reply = await new Browser(plain.app).begin();
      expect(reply.status, 'the start route exists').not.toBe(404);
      expect(reply.location).not.toContain(plain.other.issuer);
    } finally {
      await stopApp(plain.app);
    }
  }, 60_000);
});

describe('criterion 6: the ID token nonce', () => {
  test('criterion 6: a matching nonce is accepted and logs nothing about a nonce', async () => {
    const who = await person();
    const before = lines().length;
    expect((await new Browser(app).signIn(provider, who.account, { nonce: 'echo' })).session).toHaveLength(1);
    expect(lines().slice(before).filter((l) => /nonce/i.test(l))).toEqual([]);
  });

  test('criterion 6: an absent nonce is accepted, logged as a fixed line, and the code is exchanged once', async () => {
    const logged: string[][] = [];
    for (let i = 0; i < 2; i += 1) {
      const who = await person();
      const before = lines().length;
      const calls = provider.tokenCalls;
      expect((await new Browser(app).signIn(provider, who.account)).session).toHaveLength(1);
      expect(provider.tokenCalls).toBe(calls + 1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      logged.push(lines().slice(before).filter((l) => /nonce/i.test(l)));
    }
    expect(logged[0]).toHaveLength(1);
    expect(logged[1], 'the same line for a different person and attempt').toEqual(logged[0]);
  });

  test.each<[string, unknown]>([
    ['different', 'some-other-nonce'],
    ['empty', ''],
    ['a number', 12345],
    ['null', null],
    ['a list', ['x']],
  ])('criterion 6: a nonce that is %s is refused with "try again"', async (_what, value) => {
    const who = await person();
    const page = await refusedSignIn(who.account, { nonce: { value } });
    expect(page.text).toMatch(/try again/i);
    expect(await linkOf(stack.owner, who.id)).toBe('- -');
  });

  test.each<[string, Record<string, unknown>]>([
    ['another audience', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://accounts.zoho.eu' }],
    ['an expiry in the past', { iat: 1_000_000, exp: 1_000_600 }],
  ])('criterion 6: without a nonce, an ID token with %s is still refused', async (_what, claims) => {
    const who = await person();
    await refusedSignIn(who.account, { claims });
  });
});

describe('criterion 7: the provider fails', () => {
  async function timed<T>(work: () => Promise<T>) {
    const began = Date.now();
    const result = await work();
    expect(Date.now() - began, 'answered within 10 seconds').toBeLessThan(10_000);
    return result;
  }

  test.each<Fault>(['hang', 'stall', 'error', 'garbage', 'reset'])('criterion 7: at the callback, "%s" gives "try again" and no session', async (fault) => {
    const who = await person();
    const browser = new Browser(app);
    const started = await browser.begin();
    const back = provider.authorize(started.location, who.account);
    provider.faults = { token: fault };
    const { session, page } = await timed(() => browser.finish(back));
    expect(session).toEqual([]);
    expect(page.text).toMatch(/try again/i);
    expect(await sessionCount(stack.owner, who.id)).toBe(0);
    expect(await linkOf(stack.owner, who.id)).toBe('- -');
  }, 30_000);

  test.each<Fault>(['hang', 'stall', 'error', 'garbage', 'reset'])('criterion 7: at the start, "%s" gives "try again", and it works once the provider recovers', async (fault) => {
    const down = await otherApp((p) => (p.faults = { discovery: fault }));
    try {
      const browser = new Browser(down.app);
      const page = await timed(async () => browser.follow(await browser.begin()));
      expect(page.text).toMatch(/try again/i);
      down.other.faults = {};
      const who = await person();
      expect((await new Browser(down.app).signIn(down.other, who.account)).session).toHaveLength(1);
    } finally {
      await stopApp(down.app);
    }
  }, 60_000);

  // Runs last in this file, over everything the app has logged above.
  test('criterion 7: logs show no code, token, secret, email or sub', async () => {
    const who = await person();
    const { token } = await signedIn(app, provider, who);
    const stranger = { sub: 'SENTINELsubstranger', email: `SENTINELstranger@${DOMAIN}`, email_verified: true };
    await refusedSignIn(stranger);
    provider.faults = { token: 'error' };
    const browser = new Browser(app);
    const back = provider.authorize((await browser.begin()).location, who.account);
    await browser.finish(back);
    const log = app.proc.output().toLowerCase();
    for (const secret of [...provider.secrets, token, CLIENT_SECRET, who.email, who.account.sub, stranger.email, stranger.sub, 'SENTINELsub']) {
      expect(log).not.toContain(secret.toLowerCase());
    }
    expect(log).not.toMatch(/staff-[0-9a-f]{10}@/);
  });
});

describe('criterion 13: cookies and redirects', () => {
  const host = { host: 'evil.test', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'https' };

  test('criterion 13: the session cookie is HttpOnly and SameSite=Lax, and not Secure on http', async () => {
    const { cookie } = await signedIn(app, provider, await person());
    expect(cookie).toMatch(/;\s*httponly/i);
    expect(cookie).toMatch(/;\s*samesite=lax/i);
    expect(cookie).not.toMatch(/;\s*secure/i);
    expect(tokenIn(cookie).length).toBeGreaterThanOrEqual(32);
  });

  test('criterion 13: when APP_URL is https the cookie is Secure, and redirect_uri comes from APP_URL', async () => {
    const secure = await otherApp(() => {}, { APP_URL: 'https://staff.redot.test' });
    try {
      const who = await person();
      const browser = new Browser(secure.app);
      const started = await browser.begin(host);
      expect(new URL(started.location).searchParams.get('redirect_uri')).toBe('https://staff.redot.test/auth/callback');
      const { session, callback } = await browser.finish(secure.other.authorize(started.location, who.account), host);
      expect(session).toHaveLength(1);
      expect(session[0]).toMatch(/;\s*secure/i);
      expect(session[0]).toMatch(/;\s*httponly/i);
      expect(new URL(callback.location, 'https://staff.redot.test').origin).toBe('https://staff.redot.test');
    } finally {
      await stopApp(secure.app);
    }
  }, 60_000);

  test("criterion 13: redirects never use the request's Host", async () => {
    const who = await person();
    const browser = new Browser(app);
    const own = new URL(app.url).origin;
    const stays = (location: string) => {
      expect(location).not.toBe('');
      expect(location).not.toContain('evil.test');
      expect(new URL(location, app.url).origin).toBe(own);
    };
    stays((await browser.send('/', 'GET', host)).location);
    const started = await browser.begin(host);
    expect(new URL(started.location).searchParams.get('redirect_uri')).toBe(`${app.url}/auth/callback`);
    const { callback } = await browser.finish(provider.authorize(started.location, who.account), host);
    stays(callback.location);
    stays((await browser.send('/auth/sign-out', 'POST', { ...host, origin: own })).location);
  });
});
