// P-052: refused staff changes and website readings get a proper page. Built app, real database, headless Chrome.
// Every client's website is a loopback address and jobs are left waiting, so nothing leaves this computer.
import { randomUUID } from 'node:crypto';
import { request, type IncomingHttpHeaders } from 'node:http';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SERVER_URL, freePort, kill, sleep, sql, until } from './P-001-helpers';
import { worker } from './P-002-helpers';
import { closeWorld, create, fullBrief, submission, world, type World } from './P-003-helpers';
import { DOMAIN, addPerson, signedIn, staffApp, type App } from './P-033-helpers';
import { textOf } from './P-034-helpers';
import { openBrowser, type Browser } from './P-049-helpers';
import { FOCUSABLE, fill, tabThrough, visit, type Role } from './P-050-helpers';
import { listen, secretUrl } from './health-page';

let w: World;
let b: Browser;
let clientId: string;
const apps = {} as Record<'unconfigured' | 'down' | 'hung' | 'queueHung', App>;
const CLIENT_NAME = 'SENTINELclientname';

beforeAll(async () => {
  w = await world('p052');
  // The worker makes the queue. It is stopped again so that jobs stay waiting.
  const proc = worker({ ...w.stack.env, MARKETING_ANTHROPIC_API_KEY: '' });
  await until('the worker to start', 30_000, () => proc.output().includes('Worker started.'));
  await kill(proc);
  clientId = await newClient();
  const issuer = w.provider.issuer;
  apps.unconfigured = await staffApp(w.stack, issuer, { AUTH_CLIENT_ID: '' });
  apps.down = await staffApp(w.stack, issuer, { WEB_DATABASE_URL: secretUrl(await freePort()) });
  apps.hung = await staffApp(w.stack, issuer, { WEB_DATABASE_URL: secretUrl(await listen(() => {})) });
  apps.queueHung = await staffApp(w.stack, issuer, { QUEUE_DATABASE_URL: secretUrl(await listen(() => {})) });
  b = await openBrowser(w);
}, 500_000);
afterAll(async () => {
  await b?.close();
  await closeWorld(w);
}, 60_000);

async function newClient() {
  const brief = fullBrief();
  brief.business.website = 'http://127.0.0.1:1/';
  return (await create(w, submission({ name: `${CLIENT_NAME} ${randomUUID()}`, brief }))).id;
}

// ---------------------------------------------------------------- requests
interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  html: string;
  ms: number;
}

interface Press {
  /** A role of the world, a raw session token, or null for signed out. */
  as?: Role | { token: string } | null;
  origin?: string | null;
  app?: App;
  fields?: Record<string, string>;
}

function post(path: string, options: Press = {}): Promise<Reply> {
  const { as = null, app = w.app, origin = new URL(app.url).origin, fields = {} } = options;
  const data = Buffer.from(new URLSearchParams(fields).toString());
  const headers: Record<string, string | number> = { 'content-type': 'application/x-www-form-urlencoded', 'content-length': data.length };
  if (as) headers.cookie = `rmp_session=${typeof as === 'string' ? w.staff[as].token : as.token}`;
  if (origin !== null) headers.origin = origin;
  const began = Date.now();
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: app.port, path, method: 'POST', headers }, (res) => {
      let html = '';
      res.on('data', (chunk) => (html += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, html, ms: Date.now() - began }));
    });
    req.setTimeout(20_000, () => req.destroy(new Error(`POST ${path} did not answer within 20 s`)));
    req.on('error', reject);
    req.end(data);
  });
}

const STAFF = '/staff/change';
const intake = (id: string) => `/api/clients/${id}/intake`;
const addFields = (tag = randomUUID().slice(0, 8)) => ({
  change: 'add',
  name: `SENTINELsubmitted${tag}`,
  email: `sentinelsubmitted-${tag}@${DOMAIN}`,
  role: 'viewer',
});

// ---------------------------------------------------------------- what the page must hold
const TITLES: Record<number, string> = {
  401: 'You need to sign in',
  403: 'This was not allowed',
  404: 'Client not found',
  503: 'The database did not answer',
};
const SIGNED_OUT = 'You are signed out.';
const ROLE = 'Your role does not allow that.';
const REFUSED = 'This request was refused.';
const UNSURE = 'The database did not answer, so this change may not have been saved. Check the list before trying again.';
const NO_CLIENT = 'There is no such client.';
const FAILED = 'The database did not answer. Go back and try again.';

type Link = [href: string, words: string];
const SIGN_IN: Link = ['/sign-in', 'Go to sign in'];
const HOME: Link = ['/', 'Go to the home page'];
const BACK_STAFF: Link = ['/staff', 'Back to staff'];
const ALL: Link = ['/clients', 'All clients'];
const backTo = (id: string): Link => [`/clients/${id}`, 'Back to the client'];

const linksOf = (html: string) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map(([, attrs, inner]): Link => [
    /\bhref\s*=\s*"([^"]*)"/i.exec(attrs!)?.[1] ?? '',
    textOf(inner!),
  ]);

/** Criteria 1, 4 and 6: the whole of a refusal page. */
function expectPage(reply: Reply, status: number, message: string, link: Link) {
  const { html } = reply;
  expect(reply.status, html).toBe(status);
  expect(reply.headers['content-type']?.toLowerCase()).toBe('text/html; charset=utf-8');
  expect(reply.headers['cache-control']).toBe('no-store');
  expect(html).toMatch(/<html\b[^>]*\blang="en"/i);
  expect(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]).toBe(TITLES[status]);
  expect(html).toMatch(/<meta\b[^>]*name="viewport"/i);
  expect([...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/gi)].map((m) => m[1]), 'the dark logo').toEqual(['/redot-logo.png']);
  expect([...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => textOf(m[1]!))).toEqual([TITLES[status]]);
  expect(textOf(html)).toContain(message);
  expect(linksOf(html)).toEqual([link]);

  // Criterion 4: nothing on it can send anything by itself.
  expect(html).not.toMatch(/<(script|form|button|input|iframe)\b|http-equiv\s*=\s*["']?refresh|\son[a-z]+\s*=|javascript:/i);
  expect(reply.headers.refresh).toBeUndefined();

  // Criterion 6: no person, no client.
  for (const { person } of Object.values(w.staff)) {
    for (const secret of [person.email, (person as unknown as { name: string }).name]) expect(html).not.toContain(secret);
  }
  expect(html).not.toContain(CLIENT_NAME);
}

/** Criterion 5: nothing of the database, its address or what was sent. */
function expectNothingLeaked(reply: Reply, app: App) {
  const passwords = Object.values(w.stack.urls).map((url) => new URL(url).password).filter((p) => p.length > 7);
  for (const where of [reply.html, app.proc.output()]) {
    expect(where).not.toMatch(/sentinel|prisma|postgres(ql)?:\/\/|ECONN(REFUSED|RESET)|invocation|query read timeout|connection terminated/i);
    for (const password of passwords) expect(where).not.toContain(password);
  }
}

// ---------------------------------------------------------------- the database
/** Everything a refusal must leave alone. */
const state = () =>
  sql(
    w.stack.owner,
    `select concat_ws(E'\\n',
       (select coalesce(string_agg(concat_ws('|', id, name, email, role, active), ',' order by id), '') from users),
       (select count(*) from audit_log),
       (select count(*) from pgboss.job where data ? 'clientId'))`,
  );
const jobs = async (id: string) => Number(await sql(w.stack.owner, `select count(*) from pgboss.job where data->>'clientId' = '${id}'`));

/** Runs `held` in a transaction that stays open for `seconds`, and `during` while it does. */
async function whileHeld<T>(held: string, seconds: number, during: () => Promise<T>) {
  const holder = sql(w.stack.owner, `begin; ${held}; select pg_sleep(${seconds}); commit`);
  holder.catch(() => {});
  await until('the holding transaction', 10_000, async () =>
    (await sql(w.stack.owner, `select count(*) from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep'`)) !== '0',
  );
  const result = await during();
  await holder;
  return result;
}

/** The web app's database refuses every connection while `run` goes on. `run` may bring it back early. */
async function whileDown(run: (back: () => Promise<void>) => Promise<void>) {
  const back = async () => void (await sql(SERVER_URL, `alter database ${w.stack.dev} allow_connections true`));
  try {
    await sql(SERVER_URL, `alter database ${w.stack.dev} allow_connections false`);
    await sql(SERVER_URL, `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${w.stack.dev}'`);
    await run(back);
  } finally {
    await back();
  }
}

// ---------------------------------------------------------------- criteria 1, 3, 4, 6
describe('each refusal is a page that changes nothing', () => {
  type Row = [string, () => string, () => Press, number, string, (id: string) => Link];
  const staff = () => STAFF;
  const client = () => intake(clientId);
  const ROWS: Row[] = [
    ['staff, signed out', staff, () => ({}), 401, SIGNED_OUT, () => SIGN_IN],
    ['staff, an unknown session', staff, () => ({ as: { token: 'x'.repeat(43) } }), 401, SIGNED_OUT, () => SIGN_IN],
    ['intake, signed out', client, () => ({}), 401, SIGNED_OUT, () => SIGN_IN],
    ['staff, a viewer', staff, () => ({ as: 'viewer' }), 403, ROLE, () => HOME],
    ['staff, an approver', staff, () => ({ as: 'approver' }), 403, ROLE, () => HOME],
    ['intake, a viewer', client, () => ({ as: 'viewer' }), 403, ROLE, backTo],
    ['staff, no Origin', staff, () => ({ as: 'owner', origin: null }), 403, REFUSED, () => BACK_STAFF],
    ["staff, another site's Origin", staff, () => ({ as: 'owner', origin: 'https://evil.example' }), 403, REFUSED, () => BACK_STAFF],
    ['intake, no Origin', client, () => ({ as: 'approver', origin: null }), 403, REFUSED, backTo],
    ["intake, another site's Origin", client, () => ({ as: 'approver', origin: 'https://evil.example' }), 403, REFUSED, backTo],
    ['staff, sign-in not set up', staff, () => ({ as: 'owner', app: apps.unconfigured }), 403, REFUSED, () => BACK_STAFF],
    ['intake, sign-in not set up', client, () => ({ as: 'approver', app: apps.unconfigured }), 403, REFUSED, backTo],
    ['intake, an unknown client', () => intake(randomUUID()), () => ({ as: 'approver' }), 404, NO_CLIENT, () => ALL],
  ];

  test.each(ROWS)('criteria 1, 3, 4 and 6: %s', async (_name, path, options, status, message, link) => {
    const before = await state();
    const reply = await post(path(), { fields: addFields(), ...options() });
    expectPage(reply, status, message, link(clientId));
    expect(await state(), 'criterion 3').toBe(before);
  }, 60_000);

  test.each([
    ['deactivated', 'active = false'],
    ['lowered', "role = 'viewer'"],
  ])('criteria 1 and 3: an owner %s in the middle of the request gets the role page, and nothing is added', async (_what, set) => {
    const person = await addPerson(w.stack.owner, 'owner');
    const { token } = await signedIn(w.app, w.provider, person);
    const fields = addFields();
    const reply = await whileHeld(`update users set ${set} where id = '${person.id}'`, 1, () => post(STAFF, { as: { token }, fields }));
    expect(reply.ms, 'the request was waiting on the open change').toBeGreaterThan(300);
    expectPage(reply, 403, ROLE, HOME);
    expect(await sql(w.stack.owner, `select count(*) from users where email = '${fields.email}'`)).toBe('0');
  }, 60_000);

  test('criterion 6: a viewer sees the same page for a real client and an unknown one, apart from the id', async () => {
    const other = randomUUID();
    const real = await post(intake(clientId), { as: 'viewer' });
    const unknown = await post(intake(other), { as: 'viewer' });
    expect(unknown.status).toBe(real.status);
    expect(unknown.html.replaceAll(other, 'ID')).toBe(real.html.replaceAll(clientId, 'ID'));
    expectPage(unknown, 403, ROLE, backTo(other));
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 2
describe('criterion 2: an intake id that is not a UUID', () => {
  const IDS = [
    'SENTINELnot-an-id',
    '%22%3E%3Cimg%20src=x%20onerror=SENTINEL%3E',
    '"><SENTINEL>\'',
    `${randomUUID()}"SENTINEL`,
  ];
  const CASES: [string, () => Press, number, string][] = [
    ['a viewer', () => ({ as: 'viewer' }), 403, ROLE],
    ['a foreign Origin', () => ({ as: 'approver', origin: 'https://evil.example' }), 403, REFUSED],
    ['sign-in not set up', () => ({ as: 'approver', app: apps.unconfigured }), 403, REFUSED],
    ['an approver', () => ({ as: 'approver' }), 404, NO_CLIENT],
    ['a database that is down', () => ({ as: 'approver', app: apps.down }), 503, FAILED],
  ];

  // The signed-out link never holds the id, so it stays as it is.
  test('criterion 2: signed out, the link is still to sign in and the id is nowhere', async () => {
    for (const id of IDS) {
      const reply = await post(intake(id));
      expectPage(reply, 401, SIGNED_OUT, SIGN_IN);
      expect(reply.html, id).not.toMatch(/sentinel|onerror/i);
    }
  }, 60_000);

  test.each(CASES)('criterion 2: with %s, the link is All clients and the id is nowhere', async (_name, options, status, message) => {
    for (const id of IDS) {
      const reply = await post(intake(id), options());
      expectPage(reply, status, message, ALL);
      expect(reply.html, id).not.toMatch(/sentinel|onerror/i);
    }
  }, 60_000);
});

// ---------------------------------------------------------------- criteria 3 and 5: 503
describe('criterion 5: a database that does not answer', () => {
  test.each(['down', 'hung'] as const)('criteria 1 and 5: a database that is %s gives the 503 page on both routes within 10 seconds', async (which) => {
    const app = apps[which];
    const as = { token: 'x'.repeat(43) };
    const before = await state();
    const staff = await post(STAFF, { app, as, fields: addFields() });
    expectPage(staff, 503, UNSURE, BACK_STAFF);
    const read = await post(intake(clientId), { app, as, fields: { note: 'SENTINELnote' } });
    expectPage(read, 503, FAILED, backTo(clientId));
    for (const reply of [staff, read]) {
      expect(reply.ms).toBeLessThan(10_000);
      expectNothingLeaked(reply, app);
    }
    expect(await state(), 'criterion 3').toBe(before);
  }, 60_000);

  test('criteria 1, 3 and 5: a queue that hangs gives the intake 503 page and queues nothing', async () => {
    const before = await state();
    const reply = await post(intake(clientId), { app: apps.queueHung, as: 'approver' });
    expectPage(reply, 503, FAILED, backTo(clientId));
    expect(reply.ms).toBeLessThan(10_000);
    expectNothingLeaked(reply, apps.queueHung);
    expect(await state()).toBe(before);
  }, 60_000);

  test.each([
    ['during the write', 'lock table users in exclusive mode'],
    ['during the role check', 'lock table users in access exclusive mode'],
  ])('criteria 3 and 5: a staff change that hangs %s gives the page, saved once at most', async (_when, lock) => {
    const fields = addFields();
    const reply = await whileHeld(lock, 12, () => post(STAFF, { as: 'owner', fields }));
    expectPage(reply, 503, UNSURE, BACK_STAFF);
    expect(reply.ms).toBeLessThan(10_000);
    expectNothingLeaked(reply, w.app);
    await sleep(1_000);
    expect(Number(await sql(w.stack.owner, `select count(*) from users where email = '${fields.email}'`))).toBeLessThanOrEqual(1);
  }, 60_000);

  test.each([
    ['while the client is read', 'lock table clients in access exclusive mode'],
    ['while the job is added', 'lock table pgboss.job in exclusive mode'],
  ])('criteria 3 and 5: a reading that hangs %s gives the page, queued once at most', async (_when, lock) => {
    const id = await newClient();
    const reply = await whileHeld(lock, 12, () => post(intake(id), { as: 'approver' }));
    expectPage(reply, 503, FAILED, backTo(id));
    expect(reply.ms).toBeLessThan(10_000);
    expectNothingLeaked(reply, w.app);
    await sleep(1_000);
    expect(await jobs(id)).toBeLessThanOrEqual(1);
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 9
test('criterion 9: success still answers 303, and two presses make one job', async () => {
  const saved = await post(STAFF, { as: 'owner', fields: addFields() });
  expect(saved.status, saved.html).toBe(303);
  expect(saved.headers.location).toBe(`${w.origin}/staff?message=saved`);
  const id = await newClient();
  for (let i = 0; i < 2; i += 1) {
    const reply = await post(intake(id), { as: 'approver' });
    expect(reply.status, reply.html).toBe(303);
    expect(reply.headers.location).toBe(`${w.origin}/clients/${id}`);
  }
  expect(await jobs(id)).toBe(1);
}, 60_000);

// ---------------------------------------------------------------- criteria 8, 4 and 7: the browser
const h1 = () => b.evaluate<string>(`document.querySelector('h1')?.textContent.trim() ?? ''`);
const shows = (title: string) => b.waitFor(`the page "${title}"`, async () => (await h1()) === title && (await b.evaluate<boolean>(`document.readyState === 'complete' && [...document.images].every((i) => i.complete)`)));

/** A plain form POST from the page that is open, as the app's own forms send it. */
const submitTo = (action: string) =>
  b.evaluate(`(() => {
    const form = Object.assign(document.createElement('form'), { method: 'post', action: ${JSON.stringify(action)} });
    document.body.append(form);
    form.submit();
  })()`);

/** What criterion 8 compares. `link` is the page's main button. */
const look = () =>
  b.evaluate<{ text: Record<string, string>; size: Record<string, number> }>(`(() => {
    const title = document.querySelector('h1');
    const logo = [...document.images].find((i) => new URL(i.src).pathname === '/redot-logo.png');
    const link = document.querySelector('a');
    const of = (e) => getComputedStyle(e);
    const column = title.getBoundingClientRect();
    const box = logo.getBoundingClientRect();
    return {
      text: {
        background: of(document.body).backgroundColor,
        colour: of(title).color,
        titleSize: of(title).fontSize,
        titleWeight: of(title).fontWeight,
        buttonColour: of(link).backgroundColor,
        buttonText: of(link).color,
        corners: of(link).borderTopLeftRadius,
      },
      size: { columnLeft: column.left, columnWidth: column.width, logoWidth: box.width, logoHeight: box.height, buttonHeight: link.getBoundingClientRect().height },
    };
  })()`);

async function notFoundLook(width: number) {
  await visit(b, '/nowhere', null, width);
  await shows('Page not found');
  return look();
}

async function expectSameLook(reference: Awaited<ReturnType<typeof look>>, width: number) {
  const got = await look();
  expect(got.text).toEqual(reference.text);
  for (const [name, value] of Object.entries(reference.size)) expect(Math.abs(got.size[name]! - value), `${name}: ${got.size[name]} against ${value}`).toBeLessThanOrEqual(1);
  if (width !== 360) return;
  expect(await b.evaluate<number>('document.documentElement.scrollWidth'), 'no sideways scrolling').toBeLessThanOrEqual(360);
  expect(got.size.buttonHeight).toBeGreaterThanOrEqual(43.5);
}

async function expectKeyboard() {
  const controls = await b.evaluate<number[]>(FOCUSABLE);
  expect(controls).toHaveLength(1);
  const stops = await tabThrough(b);
  expect(stops).toEqual([{ index: controls[0], outlined: true }]);
}

describe('criterion 8: the look', () => {
  const PAGES: [number, () => Role | null, () => string][] = [
    [401, () => null, () => STAFF],
    [403, () => 'viewer', () => STAFF],
    [404, () => 'approver', () => intake(randomUUID())],
  ];

  test.each(PAGES)('criterion 8: the %s page matches the not-found page, wide and at 360 px', async (status, role, path) => {
    for (const width of [1360, 360]) {
      const reference = await notFoundLook(width);
      await visit(b, '/sign-in', role(), width);
      await submitTo(path());
      await shows(TITLES[status]!);
      await expectSameLook(reference, width);
      await expectKeyboard();
    }
  }, 120_000);
});

const count = (url: string) => b.requests.filter((r) => r === url).length;
/** Requests to either route. Both only take a POST, so any after the refusal would be a retry. */
const posts = () => b.requests.filter((r) => /\/staff\/change|\/intake$/.test(new URL(r).pathname)).length;

async function pressWhileDown(width: number, press: () => Promise<unknown>, message: string, link: Link, working: string) {
  const reference = await notFoundLook(width);
  await visit(b, working, 'owner', width);
  const screen = await h1();
  await whileDown(async (back) => {
    const before = posts();
    await press();
    await shows(TITLES[503]!);
    expect(await b.evaluate<string>('document.body.innerText')).toContain(message);
    expect(await b.evaluate(`[...document.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent.trim()])`)).toEqual([link]);
    await expectSameLook(reference, width);
    await expectKeyboard();
    await back();
    await sleep(2_000);
    expect(posts() - before, 'criterion 4: one POST, no retry').toBe(1);

    const followed = count(w.origin + link[0]);
    await b.evaluate(`document.querySelector('a').click()`);
    await b.waitFor('the working screen', async () => (await b.evaluate<string>('location.pathname')) === link[0] && (await h1()) === screen);
    expect(count(w.origin + link[0]) - followed, 'criterion 4: one GET').toBe(1);
    expect(posts() - before, 'criterion 4: no POST from the link').toBe(1);
  });
}

// Last, because they take the database away.
describe('criterion 7: the real buttons while the database does not answer', () => {
  test.each([1360, 360])('criteria 4, 7 and 8: "Add person" on /staff at %i px', async (width) => {
    const fields = addFields();
    await pressWhileDown(
      width,
      async () => {
        await fill(b, 'name', fields.name);
        await fill(b, 'email', fields.email);
        await b.evaluate(`[...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === 'Add person').click()`);
      },
      UNSURE,
      BACK_STAFF,
      '/staff',
    );
    expect(await sql(w.stack.owner, `select count(*) from users where email = '${fields.email}'`)).toBe('0');
  }, 90_000);

  test.each([1360, 360])('criteria 4, 7 and 8: "Read the website" on a client page at %i px', async (width) => {
    const id = await newClient();
    await pressWhileDown(
      width,
      () => b.evaluate(`[...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === 'Read the website').click()`),
      FAILED,
      backTo(id),
      `/clients/${id}`,
    );
    expect(await jobs(id)).toBe(0);
  }, 90_000);
});
