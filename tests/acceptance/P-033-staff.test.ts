// P-033 criteria 14-16: the staff command, the audit of staff changes and the scan for unprotected pages.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ROOT, cleanEnv, run, sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';

let stack: Stack;

beforeAll(async () => {
  stack = await setupStack('staff');
}, 120_000);

afterAll(async () => {
  await stack?.drop();
});

const staff = (...args: string[]) => run('npm', ['run', 'staff', '--', ...args], cleanEnv(stack.env));

async function ok(...args: string[]) {
  const result = await staff(...args);
  expect(result.code, result.output).toBe(0);
}

const person = (email: string) =>
  sql(stack.owner, `select name, role, active, auth_issuer is null, auth_subject is null from users where email = '${email}'`);
const idOf = (email: string) => sql(stack.owner, `select id from users where email = '${email}'`);
const everything = () =>
  sql(stack.owner, `select (select coalesce(jsonb_agg(u order by id), '[]') from users u), (select count(*) from audit_log)`);
/** The audit rows that name this person, oldest first. */
const audit = async (id: string) =>
  (await sql(stack.owner, `select to_jsonb(a)::text from audit_log a where to_jsonb(a)::text like '%${id}%' order by id`))
    .split('\n')
    .filter(Boolean);

const OWNER = 'first.owner@redot.global';

describe('criterion 14: the staff command', () => {
  test('criterion 14: on an empty users table it adds the first owner', async () => {
    expect(await sql(stack.owner, 'select count(*) from users')).toBe('0');
    await ok('add', '--email', OWNER, '--name', 'First Owner', '--role', 'owner');
    expect(await person(OWNER)).toBe('First Owner|owner|t|t|t');
  }, 60_000);

  test('criterion 14: it changes a role, deactivates, reactivates and unlinks', async () => {
    const email = 'second@redot.global';
    await ok('add', '--email', 'Second@Redot.Global', '--name', 'Second', '--role', 'viewer');
    expect(await person(email), 'stored in lower case').toBe('Second|viewer|t|t|t');
    await ok('role', '--email', email, '--role', 'approver');
    expect(await person(email)).toBe('Second|approver|t|t|t');
    await ok('deactivate', '--email', email);
    expect(await person(email)).toBe('Second|approver|f|t|t');
    await ok('activate', '--email', email);
    expect(await person(email)).toBe('Second|approver|t|t|t');
    await sql(stack.owner, `update users set auth_issuer = 'https://accounts.zoho.com', auth_subject = 'z-2' where email = '${email}'`);
    await ok('unlink', '--email', email);
    expect(await person(email)).toBe('Second|approver|t|t|t');
  }, 90_000);

  test.each([
    ['a bad email', ['add', '--email', 'not-an-email', '--name', 'X', '--role', 'viewer']],
    ['an empty email', ['add', '--email', '', '--name', 'X', '--role', 'viewer']],
    ['no email', ['add', '--name', 'X', '--role', 'viewer']],
    ['a bad role', ['add', '--email', 'x@redot.global', '--name', 'X', '--role', 'admin']],
    ['no name', ['add', '--email', 'x@redot.global', '--role', 'viewer']],
    ['adding an existing email', ['add', '--email', OWNER, '--name', 'Other', '--role', 'viewer']],
    ['adding an existing email in capitals', ['add', '--email', OWNER.toUpperCase(), '--name', 'Other', '--role', 'viewer']],
    ['a bad role for an existing person', ['role', '--email', OWNER, '--role', 'admin']],
    ['changing the role of an unknown email', ['role', '--email', 'who@redot.global', '--role', 'owner']],
    ['deactivating an unknown email', ['deactivate', '--email', 'who@redot.global']],
    ['activating an unknown email', ['activate', '--email', 'who@redot.global']],
    ['unlinking an unknown email', ['unlink', '--email', 'who@redot.global']],
    ['an unknown command', ['delete', '--email', OWNER]],
  ])('criterion 14: %s exits non-zero and changes nothing', async (_what, args) => {
    // Proves the command itself works, so that a missing script cannot pass as a refusal.
    await ok('activate', '--email', OWNER);
    const before = await everything();
    const result = await staff(...args);
    expect(result.code, result.output).not.toBe(0);
    expect(await everything()).toBe(before);
  }, 60_000);
});

describe('criterion 15: the audit of staff changes', () => {
  const email = 'qq.audited@redot.global';
  const newEmail = 'qq.renamed@redot.global';
  const secrets = [email, newEmail, 'qq.audited', 'qq.renamed', 'Zebulon', 'Quillfeather', 'accounts.zoho.com', 'SENTINELsubject'];

  async function change(id: string, query: string, login = stack.owner) {
    const before = await audit(id);
    await sql(login, query);
    const after = await audit(id);
    expect(after.length, `one audit row for: ${query}`).toBe(before.length + 1);
    const row = after.at(-1)!;
    for (const secret of secrets) expect(row.toLowerCase()).not.toContain(secret.toLowerCase());
    const user = decodeURIComponent(new URL(login).username) || (await sql(login, 'select session_user'));
    expect(row, 'names the database login').toContain(user);
    return JSON.stringify((JSON.parse(row) as { detail: unknown }).detail);
  }

  test('criterion 15: each change by direct SQL writes one row without personal details; a repeat writes none', async () => {
    await sql(stack.owner, `insert into users (email, name, role) values ('${email}', 'Zebulon', 'viewer')`);
    const id = await idOf(email);
    expect(await audit(id), 'adding writes one row').toHaveLength(1);
    const added = (await audit(id))[0]!;
    for (const secret of secrets) expect(added.toLowerCase()).not.toContain(secret.toLowerCase());
    expect(added).toContain('viewer');
    expect(added).toContain('true');

    const set = (assignments: string) => `update users set ${assignments} where id = '${id}'`;
    expect(await change(id, set("name = 'Quillfeather'"))).toContain('name');
    expect(await change(id, set(`email = '${newEmail}'`))).toContain('email');
    const role = await change(id, set("role = 'approver'"));
    for (const word of ['role', 'viewer', 'approver']) expect(role).toContain(word);
    const off = await change(id, set('active = false'));
    for (const word of ['active', 'true', 'false']) expect(off).toContain(word);
    await change(id, set('active = true'));
    const link = "auth_issuer = 'https://accounts.zoho.com', auth_subject = 'SENTINELsubject'";
    expect(await change(id, set(link))).toMatch(/"set"/);
    expect(await change(id, set('auth_issuer = null, auth_subject = null'))).toMatch(/"cleared"/);

    const count = (await audit(id)).length;
    for (const same of ["name = 'Quillfeather'", `email = '${newEmail}'`, "role = 'approver'", 'active = true', 'auth_issuer = null, auth_subject = null']) {
      await sql(stack.owner, set(same));
    }
    expect(await audit(id)).toHaveLength(count);
  }, 60_000);

  test('criterion 15: the web login is audited by its own name, and repeating a command writes no row', async () => {
    await ok('add', '--email', 'third@redot.global', '--name', 'Third', '--role', 'viewer');
    const id = await idOf('third@redot.global');
    const web = decodeURIComponent(new URL(stack.urls.web).username);
    expect((await audit(id))[0]).toContain(web);
    await change(id, `update users set role = 'owner' where id = '${id}'`, stack.urls.web);
    const count = (await audit(id)).length;
    await ok('role', '--email', 'third@redot.global', '--role', 'owner');
    await ok('activate', '--email', 'third@redot.global');
    await ok('unlink', '--email', 'third@redot.global');
    expect(await audit(id)).toHaveLength(count);
  }, 90_000);

  test('criterion 15: emails must be stored lower case and trimmed', async () => {
    for (const bad of ['Capital@redot.global', ' spaced@redot.global ']) {
      await expect(sql(stack.owner, `insert into users (email, name, role) values ('${bad}', 'B', 'viewer')`)).rejects.toThrow(/ERROR/);
    }
  });
});

// ---------------------------------------------------------------- the scan
const APP = join(ROOT, 'src', 'app');

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)],
  );

const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|(?<![:\\])\/\/.*$/gm, '');
const serverAction = (source: string) => /(^|[{;\n])\s*(['"])use server\2/.test(code(source));
const guarded = (source: string) => /\b(requireRole|checkRole)\s*\(/.test(code(source));

/** True when a file under src/app is reachable and must call the role check. `path` is relative to src/app. */
function needsCheck(path: string, source: string) {
  const parts = path.split('/');
  const entry = /^(page|route)\.[jt]sx?$/.test(parts.at(-1)!);
  if (!entry && !serverAction(source)) return false;
  // Route groups such as (staff) are not part of the address.
  const address = parts.slice(0, -1).filter((part) => !/^\(.*\)$/.test(part)).join('/');
  return !(address === 'health' || address === 'sign-in' || address === 'auth' || address.startsWith('auth/'));
}

describe('criterion 16: every page, route and server action calls the role check', () => {
  test('criterion 16: the scan finds what it should', () => {
    expect(needsCheck('page.tsx', '')).toBe(true);
    expect(needsCheck('clients/[id]/route.ts', '')).toBe(true);
    expect(needsCheck('clients/actions.ts', "'use server';\n")).toBe(true);
    expect(needsCheck('clients/form.tsx', 'async function save() {\n  "use server";\n}')).toBe(true);
    expect(needsCheck('(public)/sign-in/page.tsx', '')).toBe(false);
    expect(needsCheck('healthy/page.tsx', '')).toBe(true);
    expect(needsCheck('auth/callback/route.ts', '')).toBe(false);
    expect(guarded("// requireRole('viewer')\nexport default function Page() {}")).toBe(false);
  });

  test('criterion 16: no file under src/app skips it', () => {
    for (const file of ['page.tsx', 'sign-in/page.tsx', 'auth/start/route.ts', 'auth/callback/route.ts', 'auth/sign-out/route.ts']) {
      expect(existsSync(join(APP, file)), `src/app/${file}`).toBe(true);
    }
    const missing = filesIn(APP)
      .filter((file) => /\.[jt]sx?$/.test(file))
      .filter((file) => {
        const source = readFileSync(file, 'utf8');
        return needsCheck(relative(APP, file).split(sep).join('/'), source) && !guarded(source);
      });
    expect(missing).toEqual([]);
  });
});
