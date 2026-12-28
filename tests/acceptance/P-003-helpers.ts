// Shared by the P-003 tests: the built app, signed-in staff, API requests, database reads and a headless Chrome.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { expect } from 'vitest';
import { ROOT, sql, until } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { buildApp, closeApps } from './health-page';
import { addPerson, fakeProvider, signedIn, staffApp, stopApp, type App, type Person, type Provider } from './P-033-helpers';

export interface World {
  stack: Stack;
  provider: Provider;
  app: App;
  origin: string;
  staff: Record<'owner' | 'approver' | 'viewer', { person: Person; token: string }>;
}

export async function world(label: string): Promise<World> {
  await buildApp();
  const stack = await setupStack(label);
  const provider = await fakeProvider();
  const app = await staffApp(stack, provider.issuer);
  const staff = {} as World['staff'];
  for (const role of ['owner', 'approver', 'viewer'] as const) {
    const person = await addPerson(stack.owner, role);
    staff[role] = { person, token: (await signedIn(app, provider, person)).token };
  }
  return { stack, provider, app, origin: new URL(app.url).origin, staff };
}

export async function closeWorld(w?: World) {
  await closeApps();
  await stopApp(w?.app);
  w?.provider.close();
  await w?.stack.drop();
}

// ---------------------------------------------------------------- submissions
export const fullBrief = (tag = '') => ({
  business: { what_they_sell: `Sourdough bread ${tag}`, industry: 'Bakery', markets: ['Vancouver', 'Burnaby'], website: 'https://bakery.example' },
  goal: { outcome: 'sales', metric: 'Orders per week', current_value: 40, target_value: 80, deadline: '2027-06-30', value_per_result_cents: 2500 },
  audience: [{ who: 'Local families', problem: 'No fresh bread nearby' }],
  offers: [{ name: 'Weekly box', details: 'Three loaves' }],
  budget: { currency: 'CAD', monthly_ads_cents: 50000 },
  brand: { voice: 'Warm', avoid: ['Slang'] },
  channels: { available: ['facebook', 'blog'] },
  measurement: { conversion_tracking_checked: false },
  rules: { banned_claims: ['Cures anything'], regulated_industry: false },
  capacity: { approvals_per_week: 3 },
});

export interface Body {
  submissionId: string;
  name: string;
  timezone: string;
  brief: Record<string, any>;
  pastPosts: string[];
  [extra: string]: unknown;
}

export const submission = (over: Partial<Body> = {}): Body => ({
  submissionId: randomUUID(),
  name: `Client ${randomBytes(5).toString('hex')}`,
  timezone: 'America/Vancouver',
  brief: fullBrief(),
  pastPosts: [],
  ...over,
});

/** Only what criterion 2 requires. The request still has the schema's shape. */
export const minimal = (over: Partial<Body> = {}): Body =>
  submission({ brief: { business: { website: 'https://small.example' }, budget: { currency: 'CAD' } }, ...over });

export interface Answer {
  status: number;
  json: { id?: string; alreadySaved?: boolean; message?: string; fields?: Record<string, string> };
  text: string;
  ms: number;
}

export interface Send {
  as?: 'owner' | 'approver' | 'viewer' | null;
  origin?: string | null;
  /** 'omit' sends the body chunked, with no Content-Length. A number claims that length. */
  length?: 'omit' | number;
}

/** POST /api/clients with exactly these bytes. */
export function post(w: World, body: unknown, options: Send = {}): Promise<Answer> {
  const { as = 'approver', origin = w.origin, length } = options;
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const headers: Record<string, string | number> = { 'content-type': 'application/json' };
  if (as) headers.cookie = `rmp_session=${w.staff[as].token}`;
  if (origin !== null) headers.origin = origin;
  if (length === 'omit') headers['transfer-encoding'] = 'chunked';
  else headers['content-length'] = length ?? data.length;
  const began = Date.now();
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port: w.app.port, path: '/api/clients', method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        answered = true;
        let json = {};
        try {
          json = JSON.parse(text);
        } catch {
          // the status is checked by the caller
        }
        resolve({ status: res.statusCode!, json, text, ms: Date.now() - began });
      });
    });
    req.setTimeout(20_000, () => req.destroy(new Error('POST /api/clients did not answer within 20 s')));
    // The app may refuse and close before the whole body is written.
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end(data);
  });
}

// ---------------------------------------------------------------- database
const rows = async <T>(w: World, query: string): Promise<T[]> =>
  JSON.parse(await sql(w.stack.owner, `select coalesce(json_agg(t), '[]') from (${query}) t`)) as T[];

/** Everything a submission writes, counted. */
export const totals = (w: World) =>
  sql(
    w.stack.owner,
    `select concat_ws(' ', (select count(*) from clients), (select count(*) from client_briefs),
       (select count(*) from client_assets), (select count(*) from audit_log where event = 'client.submitted'))`,
  );

export async function saved(w: World, id: string) {
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return {
    clients: await rows<{ id: string; name: string; timezone: string; currency: string; status: string; created_by: string }>(w, `select * from clients where id = '${id}'`),
    briefs: await rows<{ version: number; data: Record<string, any>; confirmed_by: string | null; confirmed_at: string | null }>(w, `select * from client_briefs where client_id = '${id}'`),
    assets: await rows<{ kind: string; title: string; body: string }>(w, `select * from client_assets where client_id = '${id}'`),
    audit: await rows<{ event: string; client_id: string; subject: string | null; detail: Record<string, unknown> }>(w, `select * from audit_log where client_id = '${id}' or subject = '${id}'`),
  };
}

export async function create(w: World, body: Body = submission(), options: Send = {}) {
  const reply = await post(w, body, options);
  expect(reply.status, reply.text).toBe(201);
  expect(reply.json).toEqual({ id: body.submissionId });
  return { id: body.submissionId, ...(await saved(w, body.submissionId)) };
}

export async function theBrief(w: World, body: Body) {
  return (await create(w, body)).briefs[0]!.data;
}

export function schemaErrors(data: unknown) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  (addFormats as unknown as (a: Ajv2020) => void)(ajv);
  const validate = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'schemas/client-brief.schema.json'), 'utf8')));
  validate(data);
  return validate.errors ?? [];
}

// ---------------------------------------------------------------- pages
export async function page(w: World, path: string, as: 'owner' | 'approver' | 'viewer' | null = 'approver') {
  const response = await fetch(w.origin + path, {
    redirect: 'manual',
    headers: as ? { cookie: `rmp_session=${w.staff[as].token}` } : {},
    signal: AbortSignal.timeout(20_000),
  });
  const html = await response.text();
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ');
  return { status: response.status, location: response.headers.get('location') ?? '', html, text };
}

// ---------------------------------------------------------------- headless Chrome
// A few DevTools commands over Node's own WebSocket, so no package is added. CI's ubuntu image has Chrome.
function chromePath() {
  const found = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((path) => path && existsSync(path));
  if (!found) throw new Error('These tests need Chrome or Chromium. Set CHROME_PATH to it.');
  return found;
}

export interface Tab {
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  goto: (path: string) => Promise<void>;
  path: () => Promise<string>;
  text: () => Promise<string>;
  /** Types into the first control whose label, name or id matches. */
  fill: (label: RegExp, value: string) => Promise<void>;
  value: (label: RegExp) => Promise<string>;
  submit: () => Promise<void>;
  /** Saves the whole page as a PNG, at this width. */
  photo: (file: string, width: number) => Promise<void>;
  waitFor: (what: string, probe: () => Promise<boolean>) => Promise<void>;
  close: () => Promise<void>;
}

// Runs in the page.
const FIND = `(source) => {
  const wanted = new RegExp(source, 'i');
  const controls = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea')];
  const names = (c) => [...(c.labels ?? [])].map((l) => {
    const copy = l.cloneNode(true);
    copy.querySelectorAll('input, select, textarea').forEach((x) => x.remove());
    return copy.textContent.trim();
  }).concat(c.getAttribute('aria-label') ?? '', c.name, c.id);
  const found = controls.find((c) => names(c).some((n) => wanted.test(n)));
  if (!found) throw new Error('no control for ' + source);
  return found;
}`;

export async function openTab(w: World, as: 'owner' | 'approver' | 'viewer'): Promise<Tab> {
  const profile = mkdtempSync(join(tmpdir(), 'p003-chrome-'));
  const chrome: ChildProcess = spawn(
    chromePath(),
    ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'],
    { stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  await until('Chrome to start', 30_000, () => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n'));
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  let target: { webSocketDebuggerUrl: string } | undefined;
  await until('a Chrome tab', 10_000, async () => {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    target = list.find((t) => t.type === 'page');
    return Boolean(target);
  });
  const socket = new WebSocket(target!.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let next = 0;
  const pending = new Map<number, (message: any) => void>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const cdp = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next;
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async <T>(expression: string) => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'script failed');
    return result.result.value as T;
  };
  const waitFor = (what: string, probe: () => Promise<boolean>) => until(what, 20_000, () => probe().catch(() => false));
  const find = (label: RegExp) => `(${FIND})(${JSON.stringify(label.source)})`;

  await cdp('Network.setCookie', { name: 'rmp_session', value: w.staff[as].token, url: w.origin });
  return {
    evaluate,
    waitFor,
    async goto(path) {
      await evaluate('window.p003old = true');
      await cdp('Page.navigate', { url: w.origin + path });
      await waitFor(`${path} to load`, () => evaluate<boolean>(`!window.p003old && location.href !== 'about:blank' && document.readyState === 'complete'`));
      // Typing before React has attached would be lost.
      await waitFor('the form to be ready', () =>
        evaluate<boolean>(`!document.querySelector('form') || [...document.querySelectorAll('form')].some((f) => Object.keys(f).some((k) => k.startsWith('__react')))`),
      );
    },
    path: () => evaluate<string>('location.pathname'),
    text: () => evaluate<string>('document.body.innerText'),
    async fill(label, value) {
      await evaluate(`(() => {
        const c = ${find(label)};
        let value = ${JSON.stringify(value)};
        if (c.tagName === 'SELECT') {
          const option = [...c.options].find((o) => o.value === value || o.text === value);
          if (!option) throw new Error('no option ' + value);
          value = option.value;
        }
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(c), 'value').set.call(c, value);
        c.dispatchEvent(new Event('input', { bubbles: true }));
        c.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    },
    value: (label) => evaluate<string>(`${find(label)}.value`),
    async submit() {
      // requestSubmit without the browser's own checks, so that the server's messages can be seen.
      await evaluate(`(() => {
        const button = [...document.querySelectorAll('form button, form input[type=submit]')].find((b) => b.type === 'submit' && !/sign out/i.test(b.textContent));
        button.form.noValidate = true;
        button.click();
      })()`);
    },
    async photo(file, width) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await evaluate('document.fonts.ready.then(() => true)');
      const { cssContentSize } = await cdp('Page.getLayoutMetrics');
      const clip = { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 };
      const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
      writeFileSync(file, Buffer.from(data, 'base64'));
      await cdp('Emulation.clearDeviceMetricsOverride');
    },
    async close() {
      socket.close();
      const gone = new Promise((resolve) => chrome.once('exit', resolve));
      chrome.kill('SIGKILL');
      await gone;
      // Chrome's helper processes can outlive it briefly and still write here, so the delete may need repeating.
      await until('Chrome to finish with its profile folder', 10_000, () => {
        try {
          rmSync(profile, { recursive: true, force: true });
          return true;
        } catch (error) {
          if (['ENOTEMPTY', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
          throw error;
        }
      });
    },
  };
}
