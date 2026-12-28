// Shared by the P-034 tests: the built app, the /staff page read as a browser reads it, and its forms.
// The spec names no form fields, so requests are built from the forms the page itself serves.
import { request } from 'node:http';
import { expect } from 'vitest';
import { sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { buildApp, closeApps } from './health-page';
import { addPerson, fakeProvider, signedIn, staffApp, stopApp, type App, type Person, type Provider } from './P-033-helpers';

export interface World {
  stack: Stack;
  provider: Provider;
  app: App;
  origin: string;
}

export async function world(label: string): Promise<World> {
  await buildApp();
  const stack = await setupStack(label);
  const provider = await fakeProvider();
  const app = await staffApp(stack, provider.issuer);
  return { stack, provider, app, origin: new URL(app.url).origin };
}

export async function closeWorld(w?: World) {
  await closeApps();
  await stopApp(w?.app);
  w?.provider.close();
  await w?.stack.drop();
}

export type Staff = Person & { token: string };

/** A new person with a live session. */
export async function member(w: World, role = 'viewer'): Promise<Staff> {
  const person = await addPerson(w.stack.owner, role);
  return { ...person, token: (await signedIn(w.app, w.provider, person)).token };
}

// ---------------------------------------------------------------- HTTP
export interface Answer {
  status: number;
  location: string;
  html: string;
  text: string;
  ms: number;
}

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export const textOf = (html: string) =>
  unescape(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ').trim();

export interface Options {
  token?: string;
  origin?: string | null;
  method?: string;
}

export function send(w: World, path: string, fields?: [string, string][], options: Options = {}): Promise<Answer> {
  const { token, origin = w.origin, method = fields ? 'POST' : 'GET' } = options;
  const data = fields ? Buffer.from(new URLSearchParams(fields).toString()) : undefined;
  const headers: Record<string, string | number> = {};
  if (token) headers.cookie = `rmp_session=${token}`;
  if (data) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    headers['content-length'] = data.length;
    if (origin !== null) headers.origin = origin;
  }
  const began = Date.now();
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: w.app.port, path, method, headers }, (res) => {
      let html = '';
      res.on('data', (chunk) => (html += chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode!, location: res.headers.location ?? '', html, text: textOf(html), ms: Date.now() - began }),
      );
    });
    req.setTimeout(20_000, () => req.destroy(new Error(`${method} ${path} did not answer within 20 s`)));
    req.on('error', reject);
    req.end(data);
  });
}

export async function staffPage(w: World, token: string, path = '/staff') {
  const page = await send(w, path, undefined, { token });
  expect(page.status, `GET ${path}`).toBe(200);
  return page;
}

// ---------------------------------------------------------------- forms
interface Field {
  name: string;
  value: string;
  type: string;
  options?: string[];
}
export interface Candidate {
  fields: Field[];
  label: string;
}

const attrs = (tag: string) => {
  const found: Record<string, string> = {};
  for (const [, name, value] of tag.replace(/^<\w+/, '').matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)")?/g)) {
    found[name!.toLowerCase()] = unescape(value ?? '');
  }
  return found;
};

/** Every way to submit a form on the page to /staff/change: one entry for each button of each form. */
export function forms(html: string): Candidate[] {
  const out: Candidate[] = [];
  for (const [, open, body] of html.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)) {
    const form = attrs(open!);
    if (new URL(form.action ?? '', 'http://x/staff').pathname !== '/staff/change') continue;
    expect((form.method ?? 'get').toLowerCase(), 'forms post').toBe('post');
    const fields: Field[] = [];
    const buttons: { field?: Field; label: string }[] = [];
    for (const [tag] of body!.matchAll(/<input\b[^>]*>/gi)) {
      const a = attrs(tag);
      const type = (a.type ?? 'text').toLowerCase();
      if (type === 'submit') buttons.push({ field: a.name ? { name: a.name, value: a.value ?? '', type } : undefined, label: a.value ?? '' });
      else if (a.name && (!['checkbox', 'radio'].includes(type) || 'checked' in a)) fields.push({ name: a.name, value: a.value ?? '', type });
    }
    for (const [, tag, inner] of body!.matchAll(/(<select\b[^>]*>)([\s\S]*?)<\/select>/gi)) {
      const options = [...inner!.matchAll(/(<option\b[^>]*>)([\s\S]*?)<\/option>/gi)].map(([, o, t]) => ({
        value: attrs(o!).value ?? textOf(t!),
        selected: 'selected' in attrs(o!),
      }));
      const chosen = options.find((o) => o.selected) ?? options[0];
      fields.push({ name: attrs(tag!).name ?? '', value: chosen?.value ?? '', type: 'select', options: options.map((o) => o.value) });
    }
    for (const [, tag, inner] of body!.matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/gi)) {
      const a = attrs(tag!);
      if ((a.type ?? 'submit') !== 'submit') continue;
      buttons.push({ field: a.name ? { name: a.name, value: a.value ?? '', type: 'submit' } : undefined, label: textOf(inner!) });
    }
    for (const button of buttons) out.push({ fields: button.field ? [...fields, button.field] : fields, label: button.label });
  }
  return out;
}

const isEmail = (f: Field) => f.type === 'email' || /e-?mail/i.test(f.name);
const isName = (f: Field) => !isEmail(f) && /name/i.test(f.name) && !['hidden', 'select', 'submit'].includes(f.type);
const isRole = (f: Field) => f.type === 'select' && Boolean(f.options?.includes('approver'));
const holds = (c: Candidate, id: string) => c.fields.some((f) => f.value === id);

export type Kind = 'role' | 'deactivate' | 'reactivate';

/** The form on this page that does `kind` to this person, if there is one. */
export function formFor(html: string, kind: Kind, id: string) {
  return forms(html).find((c) => {
    if (!holds(c, id)) return false;
    if (kind === 'deactivate') return /deactivate/i.test(c.label);
    if (kind === 'reactivate') return /reactivate|(?<!de)activate/i.test(c.label);
    return c.fields.some(isRole) && !/activate/i.test(c.label);
  });
}

export const addForm = (html: string) => forms(html).find((c) => c.fields.some(isEmail) && c.fields.some(isName));

export const pairs = (fields: Field[]): [string, string][] => fields.map((f) => [f.name, f.value]);

/**
 * What the page's forms send, captured once from a sample person and then aimed at anyone.
 * This lets a test send a change that the page may rightly not offer, such as removing the last owner.
 */
export function templates(w: () => World) {
  let loaded: Promise<{ add: Candidate; role: Candidate; deactivate: Candidate; reactivate: Candidate; on: string; off: string }> | undefined;
  const load = async () => {
    const stack = w().stack;
    const viewer = await member(w(), 'owner');
    const on = (await addPerson(stack.owner, 'viewer')).id;
    const off = (await addPerson(stack.owner, 'viewer', { active: false })).id;
    const { html } = await staffPage(w(), viewer.token);
    const found = {
      add: addForm(html),
      role: formFor(html, 'role', on),
      deactivate: formFor(html, 'deactivate', on),
      reactivate: formFor(html, 'reactivate', off),
    };
    for (const [kind, form] of Object.entries(found)) expect(form, `a ${kind} form on /staff`).toBeDefined();
    // The sample owner must not count as an owner in the tests that follow.
    await sql(stack.owner, `update users set role = 'viewer' where id = '${viewer.id}' and exists (select from users where role = 'owner' and active and id <> '${viewer.id}')`);
    return { ...(found as { add: Candidate; role: Candidate; deactivate: Candidate; reactivate: Candidate }), on, off };
  };
  const get = () => (loaded ??= load().catch((error: Error) => {
    loaded = undefined;
    throw error;
  }));

  return {
    get,
    async add(name: string, email: string, role: string): Promise<[string, string][]> {
      const { add } = await get();
      return pairs(add.fields.map((f) => (isEmail(f) ? { ...f, value: email } : isName(f) ? { ...f, value: name } : isRole(f) ? { ...f, value: role } : f)));
    },
    async role(id: string, role: string): Promise<[string, string][]> {
      const t = await get();
      return pairs(t.role.fields.map((f) => (f.value === t.on ? { ...f, value: id } : isRole(f) ? { ...f, value: role } : f)));
    },
    async active(id: string, active: boolean): Promise<[string, string][]> {
      const t = await get();
      const [form, sample] = active ? [t.reactivate, t.off] : [t.deactivate, t.on];
      return pairs(form.fields.map((f) => (f.value === sample ? { ...f, value: id } : f)));
    },
    /** The names of the fields that tell the server which change is meant. */
    async actionFields(): Promise<string[]> {
      const t = await get();
      const value = (c: Candidate, name: string) => c.fields.find((f) => f.name === name)?.value;
      return t.add.fields
        .filter((f) => ['hidden', 'submit'].includes(f.type))
        .map((f) => f.name)
        .filter((name) => value(t.role, name) !== undefined && value(t.role, name) !== value(t.add, name));
    },
  };
}
