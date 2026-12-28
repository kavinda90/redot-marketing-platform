// P-047 criteria 1 to 7: scripts/prepare-database.mjs.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { open } from '../../src/db';
import { PARTS, ROOT, createDb, dropDb, sql, withDatabase, SERVER_URL, type Part } from './P-001-helpers';
import { closeApps, listen } from './health-page';
import { passwordMatches } from './P-002-helpers';
import {
  cluster, connects, expectRefused, passwordVariable, passwords, prepare, prepareEnv, prepared, secret,
  urlVariable, type Cluster, type Database, type Passwords,
} from './P-047-helpers';

let server: Cluster;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  server = await cluster();
}, 120_000);
afterAll(() => server?.stop());
afterEach(async () => {
  await closeApps();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const MIGRATIONS = readdirSync(join(ROOT, 'db/migrations')).filter((name) => name.endsWith('.sql')).sort();

const applied = (database: Database) => database.query('select name, applied_at from meta.migrations order by name');
const appliedNames = async (database: Database) => (await applied(database)).split('\n').map((line) => line.split('|')[0]);

/** Every role and table: what "changes nothing" and "no login is made or changed" look at. */
async function state(database: Database) {
  const roles = await server.admin(
    `select a.rolname, a.rolpassword, a.rolcanlogin,
       (select string_agg(setconfig::text, ';') from pg_db_role_setting s where s.setrole = a.oid),
       (select string_agg(g.rolname, ',' order by g.rolname) from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = a.oid)
     from pg_authid a where a.rolname !~ '^pg_' order by 1`,
  );
  const tables = await database.query(
    "select schemaname, tablename from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1, 2",
  );
  return { roles, tables };
}

const logins = (database: Database) =>
  server.admin(`select rolname from pg_roles where starts_with(rolname, '${database.name}_') order by 1`);

/** The app's own check: the login opens for its part and for no other. */
async function expectOwnPartOnly(urls: Record<Part, string>) {
  const saved = { ...process.env };
  try {
    for (const part of PARTS) {
      process.env[urlVariable(part)] = urls[part];
      const client = await open(part);
      await client.$disconnect();
      for (const other of PARTS.filter((p) => p !== part)) {
        process.env[urlVariable(other)] = urls[part];
        await expect(open(other), `the ${part} login passed as ${other}`).rejects.toThrow();
      }
    }
  } finally {
    for (const part of PARTS) {
      if (saved[urlVariable(part)] === undefined) delete process.env[urlVariable(part)];
      else process.env[urlVariable(part)] = saved[urlVariable(part)];
    }
  }
}

const urlsOf = (database: Database, given: Passwords) =>
  Object.fromEntries(PARTS.map((part) => [part, database.login(part, given[part])])) as Record<Part, string>;

test('criterion 1: on an empty database, as a superuser, every migration is applied and the four logins pass', async () => {
  const db = await createDb('p047');
  cleanups.push(() => dropDb(db.name));
  const given = passwords();
  const result = await prepare({
    DATABASE_URL: db.url,
    ...Object.fromEntries(PARTS.map((part) => [passwordVariable(part), given[part]])),
  });
  expect(result.code, result.output).toBe(0);
  const names = await sql(db.url, 'select name from meta.migrations order by name');
  expect(names.split('\n')).toEqual(MIGRATIONS);
  const urls = Object.fromEntries(
    PARTS.map((part) => {
      const url = new URL(withDatabase(SERVER_URL, db.name));
      url.hostname ||= 'localhost';
      url.username = `${db.name}_${part}`;
      url.password = given[part];
      return [part, url.href];
    }),
  ) as Record<Part, string>;
  // The shared server may trust everyone, so the stored password is compared too.
  for (const part of PARTS) expect(await passwordMatches(urls[part]), part).toBe(true);
  await expectOwnPartOnly(urls);
}, 120_000);

test('criterion 2: an owner that is not a superuser but may create roles gets the same result', async () => {
  const { database, given } = await prepared(server);
  expect(await database.query("select rolsuper, rolcreaterole from pg_roles where rolname = 'rmp_staging_owner'")).toBe('f|t');
  expect(await appliedNames(database)).toEqual(MIGRATIONS);
  await expectOwnPartOnly(urlsOf(database, given));
  for (const part of PARTS) expect(await connects(database.login(part, secret('wrong'))), `${part}: wrong password`).toBe(false);
}, 120_000);

test('criterion 2: a password of exactly 24 letters and digits is accepted', async () => {
  const database = await server.database();
  const given = { ...passwords(), web: 'A1b2C3d4E5f6G7h8I9j0K1l2' };
  const result = await prepare(prepareEnv(database, given));
  expect(result.code, result.output).toBe(0);
  expect(await connects(database.login('web', given.web))).toBe(true);
}, 120_000);

test('criterion 3: a second run applies nothing twice and keeps data', async () => {
  const { database, given } = await prepared(server);
  await database.query("insert into users (email, name, role) values ('kept@redot.global', 'Kept', 'owner')");
  const before = await applied(database);
  const again = await prepare(prepareEnv(database, given));
  expect(again.code, again.output).toBe(0);
  expect(again.output).not.toMatch(/Applied \d/);
  expect(await applied(database)).toBe(before);
  expect(await database.query('select email from users')).toBe('kept@redot.global');
  await expectOwnPartOnly(urlsOf(database, given));
}, 120_000);

test('criterion 3: after a password change the new one works and the old one does not', async () => {
  const { database, given } = await prepared(server);
  const changed = passwords();
  const result = await prepare(prepareEnv(database, changed));
  expect(result.code, result.output).toBe(0);
  for (const part of PARTS) {
    expect(await connects(database.login(part, changed[part])), `${part}: new`).toBe(true);
    expect(await connects(database.login(part, given[part])), `${part}: old`).toBe(false);
  }
}, 120_000);

test('criterion 4: two runs at once leave no half-applied migration, and a later run succeeds', async () => {
  for (let round = 0; round < 3; round += 1) {
    const database = await server.database();
    const given = passwords();
    const both = await Promise.all([prepare(prepareEnv(database, given)), prepare(prepareEnv(database, given))]);
    for (const result of both) expect(result.output).not.toMatch(/Cannot find module/);
    const later = await prepare(prepareEnv(database, given));
    expect(later.code, `${later.output}\nThe two runs:\n${both.map((r) => r.output).join('\n')}`).toBe(0);
    expect(await appliedNames(database)).toEqual(MIGRATIONS);
    await expectOwnPartOnly(urlsOf(database, given));
  }
}, 180_000);

const BAD: [string, (given: Passwords) => Record<string, string | undefined>, string[]][] = [
  ['DATABASE_URL missing', () => ({ DATABASE_URL: undefined }), ['DATABASE_URL']],
  ['DATABASE_URL empty', () => ({ DATABASE_URL: '' }), ['DATABASE_URL']],
  ...PARTS.flatMap((part): typeof BAD => {
    const name = passwordVariable(part);
    return [
      [`${name} missing`, () => ({ [name]: undefined }), [name]],
      [`${name} empty`, () => ({ [name]: '' }), [name]],
      [`${name} of 23 characters`, () => ({ [name]: secret('x').slice(0, 23) }), [name]],
      [`${name} with a symbol`, () => ({ [name]: `${secret('x')}'` }), [name]],
    ];
  }),
  ['a password with a space', () => ({ WEB_DB_PASSWORD: `${secret('x')} y` }), ['WEB_DB_PASSWORD']],
  ['a password with a newline at the end', () => ({ WEB_DB_PASSWORD: `${secret('x')}\n` }), ['WEB_DB_PASSWORD']],
  ['a password used twice', (given) => ({ QUEUE_DB_PASSWORD: given.agent }), ['AGENT_DB_PASSWORD', 'QUEUE_DB_PASSWORD']],
];

test.each(BAD)('criterion 5: %s exits non-zero, names the variable and changes nothing', async (_name, change, names) => {
  const database = await server.database();
  const given = passwords();
  const env: Record<string, string> = prepareEnv(database, given);
  for (const [key, value] of Object.entries(change(given))) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const before = await state(database);
  const result = await prepare(env);
  expectRefused(result);
  expect(names.some((name) => result.output.includes(name)), result.output).toBe(true);
  expect(await state(database)).toEqual(before);
}, 60_000);

test('criterion 6: a user that may not create roles is told so, and nothing changes', async () => {
  const password = secret('plain');
  await server.admin(`create role plain_user login nocreaterole password '${password}'`);
  await server.admin('create database plain_db owner plain_user');
  const database = { query: (q: string) => server.admin(q, 'plain_db') } as Database;
  const before = await state(database);
  const result = await prepare({
    ...prepareEnv({ ownerUrl: server.url('plain_user', password, 'plain_db') } as Database, passwords()),
  });
  expectRefused(result);
  expect(result.output).toMatch(/create\s*roles?/i);
  expect(await state(database)).toEqual(before);
}, 60_000);

test('criterion 6: without psql on the path it exits non-zero, says so and changes nothing', async () => {
  const database = await server.database();
  const dir = mkdtempSync(join(tmpdir(), 'p047-path-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const tool of ['sh', 'dirname', 'basename']) {
    symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim().replace(/^(?!\/)/, '/bin/'), join(dir, tool));
  }
  const before = await state(database);
  const result = await prepare({ ...prepareEnv(database, passwords()), PATH: dir });
  expectRefused(result);
  expect(result.output).toMatch(/psql/i);
  expect(await state(database)).toEqual(before);
}, 60_000);

test('criterion 6: a database named rmp is refused and nothing changes', async () => {
  const database = await server.database('rmp');
  const before = await state(database);
  const result = await prepare(prepareEnv(database, passwords()));
  expectRefused(result);
  expect(result.output).toContain('rmp');
  expect(await state(database)).toEqual(before);
}, 60_000);

test.each([
  ['a server that never answers', () => listen(() => {})],
  ['a closed port', () => listen((socket) => socket.destroy())],
])('criterion 6: %s ends non-zero within 15 seconds', async (_name, port) => {
  const url = `postgres://sentineluser:${secret('down')}@127.0.0.1:${await port()}/sentineldb`;
  const began = Date.now();
  const result = await prepare(prepareEnv({ ownerUrl: url } as Database, passwords()));
  expectRefused(result);
  expect(Date.now() - began).toBeLessThan(15_000);
}, 90_000);

test('criterion 7: a DATABASE_URL that is not a URL, or has a wrong password, is not echoed', async () => {
  const database = await server.database();
  const text = secret('notaurl');
  const bad = await prepare({ ...prepareEnv(database, passwords()), DATABASE_URL: text });
  expectRefused(bad);
  expect(bad.output).not.toContain(text);
  const wrong = secret('wrongowner');
  const refused = await prepare({ ...prepareEnv(database, passwords()), DATABASE_URL: server.url('rmp_staging_owner', wrong, database.name) });
  expectRefused(refused);
  expect(refused.output).not.toContain(wrong);
}, 60_000);

test('criterion 7: no login password is passed in the arguments of psql', async () => {
  const database = await server.database();
  const dir = mkdtempSync(join(tmpdir(), 'p047-args-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const real = execFileSync('sh', ['-c', 'command -v psql'], { encoding: 'utf8' }).trim();
  const log = join(dir, 'args');
  writeFileSync(join(dir, 'psql'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(join(dir, 'psql'), 0o755);
  const given = passwords();
  const result = await prepare({ ...prepareEnv(database, given), PATH: `${dir}${delimiter}${process.env.PATH}` });
  expect(result.code, result.output).toBe(0);
  const args = readFileSync(log, 'utf8');
  for (const password of Object.values(given)) expect(args).not.toContain(password);
}, 120_000);

/** Only what the job needs: no node_modules, as the job installs no packages. */
function bareCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'p047-copy-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['scripts', 'db', 'package.json']) cpSync(join(ROOT, path), join(dir, path), { recursive: true });
  return dir;
}

test('criterion 1: prepare runs with no packages installed', async () => {
  const database = await server.database();
  const result = await prepare(prepareEnv(database, passwords()), bareCopy());
  expect(result.code, result.output).toBe(0);
  expect(await appliedNames(database)).toEqual(MIGRATIONS);
}, 120_000);

test('criterion 6: a failed migration exits non-zero and makes no login', async () => {
  const database = await server.database();
  const dir = bareCopy();
  writeFileSync(join(dir, 'db/migrations/9999_broken.sql'), 'create table public.half (id int);\nselect no_such_function();\n');
  const result = await prepare(prepareEnv(database, passwords()), dir);
  expectRefused(result);
  expect(await appliedNames(database), 'it got as far as the broken migration').toEqual(MIGRATIONS);
  expect(await database.query("select to_regclass('public.half') is null")).toBe('t');
  expect(await logins(database)).toBe('');
}, 120_000);

test('criterion 6: a failed migration changes no existing login', async () => {
  const { database } = await prepared(server);
  const dir = bareCopy();
  writeFileSync(join(dir, 'db/migrations/9999_broken.sql'), 'select no_such_function();\n');
  const before = await state(database);
  const result = await prepare(prepareEnv(database, passwords()), dir);
  expectRefused(result);
  expect(await state(database)).toEqual(before);
}, 120_000);
