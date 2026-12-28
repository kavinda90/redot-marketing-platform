// P-050 criteria 1, 2 and 8 to 13: sign-in, home, staff, not-found, the error page, and every screen on a phone.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are built freely */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql, until } from './P-001-helpers';
import { closeWorld, create, fullBrief, minimal, page, submission, world, type World } from './P-003-helpers';
import { DOMAIN, staffApp, stopApp } from './P-033-helpers';
import { addRun, suggest } from './P-040-helpers';
import { openBrowser, type Browser } from './P-049-helpers';
import {
  FOCUSABLE, SHOWN, fill, levels, quoted, replies, save, staffName, tabThrough, visit, type Role,
} from './P-050-helpers';

let w: World;
let b: Browser;
beforeAll(async () => {
  w = await world('p050screens');
  b = await openBrowser(w);
}, 500_000);
afterAll(async () => {
  await b?.close();
  await closeWorld(w);
}, 60_000);

const ROLES = ['owner', 'approver', 'viewer'] as const;
const mainText = () => b.evaluate<string>(`document.querySelector('main').innerText`);
const alerts = () => b.evaluate<string[]>(`[...document.querySelectorAll('[role=alert]')].map((e) => e.textContent.trim()).filter(Boolean)`);
const h1s = () => b.evaluate<string[]>(`[...document.querySelectorAll('h1')].map((h) => h.textContent.trim())`);
const RED = 'rgb(211, 20, 28)';

/** What a page without a menu holds. */
const plain = () =>
  b.evaluate<{ logo: { alt: string; linked: boolean; drawn: boolean; width: number } | null; menu: boolean; text: string }>(`(() => {
    const logo = [...document.images].find((i) => new URL(i.src).pathname.endsWith('/redot-logo.png'));
    return {
      logo: logo ? { alt: logo.alt, linked: Boolean(logo.closest('a')), drawn: logo.complete && logo.naturalWidth > 0, width: logo.getBoundingClientRect().width } : null,
      menu: Boolean(document.querySelector('nav, a[href="/clients"], a[href="/staff"], form[action="/auth/sign-out"], img[src*="redot-logo-white"]')),
      text: document.body.innerText,
    };
  })()`);

const backgroundOf = (expression: string) => b.evaluate<string>(`getComputedStyle(${expression}).backgroundColor`);
const linkTo = (href: string) => `[...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === '${href}')`;

// ---------------------------------------------------------------- criterion 1
describe('criterion 1: sign-in', () => {
  test.each([
    ['', ''],
    ['?message=no_access', 'You have no access. Ask an owner of the platform for help.'],
    ['?message=try_again', 'Sign-in did not finish. Please try again.'],
    ['?message=SENTINELunknown', ''],
    ['?message=toString', ''],
  ])('criterion 1: /sign-in%s has the dark logo, one h1, the main button and no menu', async (query, message) => {
    await visit(b, `/sign-in${query}`, null);
    const got = await plain();
    expect(got.logo).toMatchObject({ alt: 'Redot', linked: false, drawn: true });
    expect(got.menu).toBe(false);
    expect(await h1s()).toEqual(['Sign in']);
    expect(await b.evaluate(`(${linkTo('/auth/start')}).textContent.trim()`)).toBe('Sign in with Zoho');
    expect(await backgroundOf(linkTo('/auth/start'))).toBe(RED);
    expect(await alerts()).toEqual(message ? [message] : []);
    expect(got.text).not.toContain('SENTINEL');
  }, 60_000);

  test('criterion 1: without the sign-in settings it says so, with the logo and no button', async () => {
    const bare = await staffApp(w.stack, `http://127.0.0.1:9`, { AUTH_EMAIL_DOMAIN: '' });
    try {
      const html = await (await fetch(`${bare.url.replace(/\/$/, '')}/sign-in`)).text();
      expect(html).toContain('Sign-in is not set up. See START-HERE.md.');
      expect(html).toContain('/redot-logo.png');
      expect(html).not.toContain('href="/auth/start"');
    } finally {
      await stopApp(bare);
    }
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 2
describe('criterion 2: home', () => {
  test.each(ROLES)('criterion 2: an %s sees the refusal in an alert, then who they are, and their screens', async (role) => {
    await visit(b, '/?message=forbidden', role);
    expect(await alerts()).toEqual(['Your role does not allow that.']);
    const who = `Signed in as ${staffName(w, role)}. Role: ${role}.`;
    const text = await mainText();
    expect(text).toContain(who);
    expect(text.indexOf('Your role does not allow that.')).toBeLessThan(text.indexOf(who));
    const links = await b.evaluate<string[]>(`[...document.querySelectorAll('main a')].map((a) => a.getAttribute('href')).sort()`);
    expect(links).toEqual(role === 'owner' ? ['/clients', '/staff'] : ['/clients']);
    expect(text).toContain('Every client and their brief');
    expect(text.includes('Who may sign in, and their role')).toBe(role === 'owner');
    expect(await h1s()).toEqual(['Redot marketing platform']);
  }, 60_000);

  test.each(['/', '/?message=SENTINELunknown'])('criterion 2: %s has no alert', async (path) => {
    await visit(b, path, 'viewer');
    expect(await alerts()).toEqual([]);
    expect(await mainText()).not.toContain('Your role does not allow that.');
    expect(await mainText()).not.toContain('SENTINEL');
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 8
const MESSAGES = {
  saved: 'Saved.',
  name: 'Enter a name of up to 100 characters. Nothing was changed.',
  email: 'Enter a valid email address. Nothing was changed.',
  domain: 'The email must be a work address. Nothing was changed.',
  role: 'Choose a role from the list. Nothing was changed.',
  person: 'That person was not found. Nothing was changed.',
  action: 'That change is not known. Nothing was changed.',
  exists: 'That email has already been added. Nothing was changed.',
  last_owner: 'There must be at least one active owner. Nothing was changed.',
};

async function addStaff(name: string, email: string, active: boolean) {
  await sql(w.stack.owner, `insert into users (name, email, role, active) values ('${quoted(name)}', '${email}', 'viewer', ${active})`);
}

describe('criterion 8: staff', () => {
  test('criterion 8: each person shows name, email, role and state, and the buttons name the email', async () => {
    await addStaff('Gone Person', `gone@${DOMAIN}`, false);
    await addStaff('Here Person', `here@${DOMAIN}`, true);
    await visit(b, '/staff', 'owner');
    for (const [name, email, active] of [['Gone Person', `gone@${DOMAIN}`, false], ['Here Person', `here@${DOMAIN}`, true]] as const) {
      const row = await b.evaluate<{ text: string; buttons: { shown: string; name: string }[]; select: string }>(`(() => {
        const nameOf = (e) => (e.getAttribute('aria-labelledby')?.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
          ?? e.getAttribute('aria-label') ?? e.textContent).replace(/\\s+/g, ' ').trim();
        const li = [...document.querySelectorAll('main li')].find((x) => x.innerText.includes('${email}'));
        const select = li.querySelector('select');
        // The person's words only: the role choices and buttons would otherwise always say "viewer".
        const words = [];
        const walk = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          if (!node.parentElement.closest('select, button, label')) words.push(node.data);
        }
        return {
          text: words.join('').replace(/\\s+/g, ' '),
          buttons: [...li.querySelectorAll('button')].map((x) => ({ shown: x.innerText.trim(), name: nameOf(x) })),
          select: select.getAttribute('aria-label') ?? nameOf(select.labels[0]),
        };
      })()`);
      expect(row.text).toContain(name);
      expect(row.text).toContain(email);
      expect(row.text).toMatch(/\bviewer\b/);
      expect(row.text).toMatch(active ? /(?<!in)\bactive\b/ : /\binactive\b/);
      expect(row.buttons.map((x) => x.shown)).toEqual(['Change role', active ? 'Deactivate' : 'Reactivate']);
      for (const button of row.buttons) {
        expect(button.name.startsWith(button.shown), button.name).toBe(true);
        expect(button.name).toContain(email);
      }
      expect(row.select).toBe(`Role of ${email}`);
    }
    expect(await h1s()).toEqual(['Staff']);
  }, 60_000);

  test('criterion 8: every message code shows its text in an alert, and an unknown code shows nothing', async () => {
    for (const [code, message] of Object.entries(MESSAGES)) {
      await visit(b, `/staff?message=${code}`, 'owner');
      expect(await alerts(), code).toEqual([message]);
    }
    for (const code of ['SENTINELunknown', '__proto__', '']) {
      await visit(b, `/staff?message=${code}`, 'owner');
      expect(await alerts(), code).toEqual([]);
      expect(await mainText()).not.toContain('SENTINEL');
    }
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 9
describe('criterion 9: not found', () => {
  const PATHS: [string, Role | null][] = [
    ['/SENTINELnowhere', null],
    ['/SENTINELnowhere', 'owner'],
    ['/clients/SENTINEL/nowhere/deeper', 'viewer'],
    ['/staff/SENTINELnowhere', null],
    [`/clients/${randomUUID()}`, 'viewer'],
    ['/clients/SENTINELnot-a-uuid', 'viewer'],
    [`/clients/${randomUUID()}/edit`, 'approver'],
    ['/clients/SENTINELnot-a-uuid/edit', 'owner'],
  ];

  test.each(PATHS)('criterion 9: %s as %s answers 404 in plain words with a way home', async (path, role) => {
    await create(w, submission({ name: `SENTINELclient ${randomUUID()}` }));
    const reply = await page(w, path, role);
    expect(reply.status).toBe(404);
    for (const name of [...ROLES.map((r) => staffName(w, r)), 'SENTINELclient']) expect(reply.html).not.toContain(name);

    await visit(b, path, role);
    const got = await plain();
    expect(got.logo).toMatchObject({ alt: 'Redot', linked: false, drawn: true });
    expect(got.menu).toBe(false);
    expect(await h1s()).toEqual(['Page not found']);
    expect(got.text).toContain('This address does not exist, or what was here is gone.');
    expect(await b.evaluate(`(${linkTo('/')}).textContent.trim()`)).toBe('Go to the home page');
    expect(got.text).not.toContain('SENTINEL');
    expect(got.text).not.toContain(path.split('/')[2] ?? path);
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 10
/** Holds `clients` locked while `run` goes on. `run` may let go early. */
async function whileLocked(run: (release: () => Promise<void>) => Promise<void>) {
  const holder = spawn('psql', [w.stack.owner, '-Xq', '-c', 'begin; lock table clients in access exclusive mode; select pg_sleep(120)'], { stdio: 'ignore' });
  const locks = `from pg_locks where relation = 'clients'::regclass and mode = 'AccessExclusiveLock' and granted
    and database = (select oid from pg_database where datname = current_database())`;
  const release = async () => {
    await sql(w.stack.owner, `select pg_terminate_backend(pid) ${locks}`);
    await until('the lock to go', 10_000, async () => (await sql(w.stack.owner, `select count(*) ${locks}`)) === '0');
  };
  try {
    await until('the lock', 10_000, async () => (await sql(w.stack.owner, `select count(*) ${locks}`)) === '1');
    await run(release);
  } finally {
    await release();
    holder.kill('SIGKILL');
  }
}

const errorShown = () => b.waitFor('the error page', async () => (await h1s()).join() === 'This page could not be shown');
const TRY_AGAIN = `[...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Try again')`;

test('criterion 10: when the client list cannot be read, the error page says so, gives nothing away and can try again', async () => {
  const name = 'SENTINELlisted';
  await create(w, submission({ name }));
  await whileLocked(async (release) => {
    const reply = await page(w, '/clients', 'owner');
    expect(reply.status).toBe(500);
    expect(reply.html).not.toContain(name);
    expect(reply.html).not.toMatch(/query read timeout|prisma|select /i);

    await visit(b, '/clients', 'owner');
    await errorShown();
    const got = await plain();
    expect(got.logo).toMatchObject({ alt: 'Redot', linked: false });
    expect(got.menu).toBe(false);
    expect(got.text).toContain(
      'Try again. If you were saving something, check whether it was saved before sending it again. If this keeps happening, tell an owner of the platform.',
    );
    expect(got.text).not.toMatch(/timeout|timed out|prisma|select |exception|digest|server components|SENTINEL/i);
    expect(got.text).not.toContain(staffName(w, 'owner'));
    expect(await alerts()).toEqual([]);
    expect(await b.evaluate(`(${linkTo('/')}).textContent.trim()`)).toBe('Go to the home page');
    expect(await backgroundOf(TRY_AGAIN)).toBe(RED);

    await release();
    await b.waitFor('the button to be ready', () => b.evaluate<boolean>(`Object.keys(${TRY_AGAIN}).some((k) => k.startsWith('__react'))`));
    await b.evaluate(`(${TRY_AGAIN}).focus()`);
    await b.press('Enter');
    await b.waitFor('the client list', async () => (await mainText()).includes(name));
    expect(await h1s()).toEqual(['Clients']);
  });
}, 90_000);

// ---------------------------------------------------------------- criteria 11 and 12: every screen
const SCREENS = ['sign-in', 'sign-in with a message', 'home', 'new client', 'edit brief', 'staff', 'not found', 'error'] as const;
type Screen = (typeof SCREENS)[number];

/** Opens a screen and runs `check` on it. */
async function on(screen: Screen, width: number, check: () => Promise<void>, id = '') {
  const paths: Record<Screen, [string, Role | null]> = {
    'sign-in': ['/sign-in', null],
    'sign-in with a message': ['/sign-in?message=no_access', null],
    home: ['/?message=forbidden', 'owner'],
    'new client': ['/clients/new', 'owner'],
    'edit brief': [`/clients/${id}/edit`, 'owner'],
    staff: ['/staff?message=last_owner', 'owner'],
    'not found': ['/nowhere', null],
    error: ['/clients', 'owner'],
  };
  const [path, role] = paths[screen];
  if (screen !== 'error') {
    await visit(b, path, role, width);
    return check();
  }
  await whileLocked(async () => {
    await visit(b, path, role, width);
    await errorShown();
    await check();
  });
}

/** A client with long words everywhere, gaps to mark and a suggestion to use. */
async function awkwardClient() {
  const long = (n: number) => 'W'.repeat(n);
  const brief: any = fullBrief();
  brief.business = { ...brief.business, what_they_sell: long(5_000), markets: [long(5_000)] };
  delete brief.business.industry;
  brief.offers = [{ name: long(5_000), details: long(5_000) }];
  const { id } = await create(w, submission({ name: long(200), brief, pastPosts: [long(5_000)] }));
  await addRun(w, id, { 'business.industry': suggest(long(2_000), long(300)) }, long(3_000));
  return id;
}

/** Wider than the window, or too low to press. */
const problems = () =>
  b.evaluate<string[]>(`(() => {
    const shown = ${SHOWN};
    const found = [];
    if (document.documentElement.scrollWidth > 360) found.push('scrolls sideways: ' + document.documentElement.scrollWidth);
    const low = (e, what) => {
      const { height, right } = e.getBoundingClientRect();
      if (height < 43.5) found.push(what + ' is ' + height + ' px high: ' + (e.name || e.textContent.trim()).slice(0, 60));
      if (right > 360.5) found.push(what + ' ends at ' + right + ' px: ' + (e.name || e.textContent.trim()).slice(0, 60));
    };
    for (const e of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea, button')) {
      if (shown(e)) low(e, e.tagName.toLowerCase());
    }
    for (const e of document.querySelectorAll('input[type=checkbox], input[type=radio]')) {
      if (shown(e)) low(e.labels[0] ?? e, 'tick-box label');
    }
    for (const e of document.querySelectorAll('main nav a, a[href="/auth/start"]')) if (shown(e)) low(e, 'link');
    return found;
  })()`);

describe('criterion 11: 360 px wide', () => {
  test('criterion 11: no screen scrolls sideways and everything to press is at least 44 px high', async () => {
    const id = await awkwardClient();
    await addStaff('W'.repeat(100), `${'w'.repeat(60)}@${DOMAIN}`, true);
    for (const screen of SCREENS) {
      await on(screen, 360, async () => expect(await problems(), screen).toEqual([]), id);
    }
  }, 180_000);

  test.each(['new client', 'edit brief'] as const)('criterion 11: %s with messages showing still fits', async (screen) => {
    const id = await awkwardClient();
    await on(screen, 360, async () => {
      if (screen === 'new client') await fill(b, 'name', 'W'.repeat(200));
      const message = `SENTINEL${'W'.repeat(300)}`;
      const paths = ['brief.business.website', 'brief.business.markets.0', 'brief.goal.outcome', 'brief.goal.deadline', `brief.${'x'.repeat(300)}`, 'pastPosts'];
      await replies(b, { status: 400, body: { message: 'Nothing was saved. Check these fields.', fields: Object.fromEntries(paths.map((p) => [p, message])) } });
      await save(b);
      expect(await mainText()).toContain(message);
      expect(await problems()).toEqual([]);
    }, id);
  }, 90_000);
});

describe('criterion 12: keyboard and headings', () => {
  test.each(SCREENS.filter((s) => s !== 'sign-in with a message'))('criterion 12: on %s Tab reaches every control in order, outlined', async (screen) => {
    const id = screen === 'edit brief' ? await awkwardClient() : '';
    for (const width of [1360, 360]) {
      await on(screen, width, async () => {
        const controls = await b.evaluate<number[]>(FOCUSABLE);
        expect(controls.length).toBeGreaterThan(0);
        const stops = await tabThrough(b);
        expect(stops.map((s) => s.index), `${screen} at ${width}`).toEqual(controls);
        expect(stops.filter((s) => !s.outlined), `${screen} at ${width}`).toEqual([]);
      }, id);
    }
  }, 180_000);

  test('criterion 12: each screen has one h1 and skips no heading level', async () => {
    const full = (await create(w)).id;
    const gaps = (await create(w, minimal())).id;
    for (const [screen, id] of [...SCREENS.map((s) => [s, full] as const), ['edit brief', gaps] as const]) {
      await on(screen, 1360, async () => {
        const found = await levels(b);
        expect(found[0], screen).toBe(1);
        expect(found.filter((l) => l === 1), screen).toHaveLength(1);
        found.forEach((level, i) => i && expect(level - found[i - 1]!, `${screen}: ${found}`).toBeLessThanOrEqual(1));
      }, id);
    }
  }, 120_000);
});

// ---------------------------------------------------------------- criterion 13
test('criterion 13: HTML in names, answers, suggestions and messages stays plain text', async () => {
  const evil = (where: string) => `<img src=x onerror="window.pwned=1">${where}`;
  const brief: any = fullBrief();
  delete brief.business.industry;
  brief.brand.voice = evil('voice');
  const { id } = await create(w, submission({ name: evil('name'), brief }));
  await addRun(w, id, { 'business.industry': suggest(evil('value'), evil('quote')) }, evil('quote'));
  await addStaff(evil('staff'), `evil@${DOMAIN}`, true);
  const clean = () => b.evaluate(`[window.pwned ?? null, document.querySelectorAll('img[onerror]').length]`);

  await visit(b, '/staff', 'owner');
  expect(await mainText()).toContain(evil('staff'));
  expect(await clean()).toEqual([null, 0]);

  await visit(b, `/clients/${id}/edit`);
  for (const where of ['name', 'value', 'quote']) expect(await mainText()).toContain(evil(where));
  await replies(b, { status: 400, body: { message: evil('message'), fields: { 'brief.brand.voice': evil('field') } } });
  await save(b);
  expect(await mainText()).toContain(evil('field'));
  expect(await clean()).toEqual([null, 0]);
}, 90_000);

test("criterion 13: one client's edit page shows nothing of another's", async () => {
  const one = await create(w, submission({ name: 'AAAmine', brief: fullBrief('AAAanswer'), pastPosts: ['AAApost'] }));
  const two = await create(w, submission({ name: 'BBBother', brief: fullBrief('BBBanswer'), pastPosts: ['BBBpost'] }));
  await addRun(w, two.id, { 'brand.languages': suggest(['BBBsuggestion'], 'BBBquote') }, 'BBBquote');
  const got = await page(w, `/clients/${one.id}/edit`);
  expect(got.status).toBe(200);
  for (const mine of ['AAAmine', 'AAAanswer']) expect(got.html).toContain(mine);
  expect(got.html).not.toContain('BBB');
  expect(got.html).not.toContain(two.id);
});
