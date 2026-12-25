// Criteria 7 and 8: the env file and the logins that scripts/setup.mjs makes.
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { PARTS, SERVER_URL, sql, urlVariable } from './P-001-helpers';
import { partUrls, password, passwordMatches, sandbox, setupStack, type Sandbox } from './P-002-helpers';

const boxes: Sandbox[] = [];

afterEach(async () => {
  for (const box of boxes.splice(0)) await box.drop();
}, 60_000);

function fresh(label = 'dev') {
  const box = sandbox(label);
  boxes.push(box);
  return box;
}

const NAMES = ['DATABASE_URL', ...PARTS.map(urlVariable)].sort();
const mode = (path: string) => statSync(path).mode & 0o777;

/** Everything about one dev database's logins that a later run could change. */
const logins = (dev: string) =>
  sql(
    SERVER_URL,
    `select a.oid, a.rolname, a.rolpassword, a.rolcanlogin, a.rolsuper,
       (select string_agg(setconfig::text, ';') from pg_db_role_setting s where s.setrole = a.oid),
       (select string_agg(g.rolname, ',' order by g.rolname) from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = a.oid)
     from pg_authid a where a.rolname in (${PARTS.map((part) => `'${dev}_${part}'`).join(', ')}) order by a.rolname`,
  );

async function expectWorking(values: Record<string, string>) {
  const urls = partUrls(values);
  for (const part of PARTS) {
    expect(await sql(urls[part], 'select current_user'), part).toBe(`rmp_${part}`);
    expect(await passwordMatches(urls[part]), `${part}: password in the file`).toBe(true);
  }
}

function expectNoPassword(output: string, values: Record<string, string>) {
  for (const url of Object.values(partUrls(values))) {
    expect(password(url), 'each login needs a password').not.toBe('');
    expect(output).not.toContain(password(url));
    expect(output).not.toContain(new URL(url).password);
  }
}

test('criterion 7: setup writes all five URLs to an owner-only file and prints no password', async () => {
  const box = fresh();
  const result = await box.setup();
  expect(result.code, result.output).toBe(0);
  expect(Object.keys(box.values()).sort()).toEqual(NAMES);
  expect(mode(box.envFile) & 0o077, `mode ${mode(box.envFile).toString(8)}`).toBe(0);
  await expectWorking(box.values());
  expectNoPassword(result.output, box.values());
  const passwords = Object.values(partUrls(box.values())).map(password);
  expect(new Set(passwords).size, 'each login has its own password').toBe(4);
}, 120_000);

test('criterion 7: passwords never appear in the arguments of the commands setup runs', async () => {
  const box = fresh();
  // A stand-in psql that records its arguments, then runs the real one.
  const real = execFileSync('sh', ['-c', 'command -v psql'], { encoding: 'utf8' }).trim();
  const log = join(box.dir, 'args');
  writeFileSync(join(box.dir, 'psql'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(join(box.dir, 'psql'), 0o755);
  const result = await box.setup({ PATH: `${box.dir}${delimiter}${process.env.PATH}` });
  expect(result.code, result.output).toBe(0);
  const args = readFileSync(log, 'utf8');
  expect(args).not.toBe('');
  expectNoPassword(args, box.values());
}, 120_000);

test('criterion 7: a second run changes neither the file nor the logins', async () => {
  const box = fresh();
  const first = await box.setup();
  expect(first.code, first.output).toBe(0);
  const file = readFileSync(box.envFile, 'utf8');
  const before = await logins(box.dev);
  expect(before.split('\n')).toHaveLength(4);

  const again = await box.setup();
  expect(again.code, again.output).toBe(0);
  expect(readFileSync(box.envFile, 'utf8')).toBe(file);
  expect(await logins(box.dev)).toBe(before);
  expectNoPassword(again.output, box.values());
}, 120_000);

test('criterion 7: a file with only DATABASE_URL keeps every line and gains the other four', async () => {
  const box = fresh();
  // As P-001 or a developer may have left it: comments, another setting, no final newline, readable by others.
  const original = '# mine\nDATABASE_URL=postgres://localhost/kept_by_hand\n\nEXTRA=1';
  writeFileSync(box.envFile, original);
  chmodSync(box.envFile, 0o644);

  const result = await box.setup();
  expect(result.code, result.output).toBe(0);
  const file = readFileSync(box.envFile, 'utf8');
  expect(file.startsWith(`${original}\n`), 'every existing line is kept').toBe(true);
  expect(box.values()).toMatchObject({ DATABASE_URL: 'postgres://localhost/kept_by_hand', EXTRA: '1' });
  expect(Object.keys(box.values()).sort()).toEqual([...NAMES, 'EXTRA'].sort());
  expect(mode(box.envFile) & 0o077, `mode ${mode(box.envFile).toString(8)}`).toBe(0);
  await expectWorking(box.values());
  expectNoPassword(result.output, box.values());
}, 120_000);

test('criterion 7: a file missing one URL gets that one back, and the other logins keep their passwords', async () => {
  const box = fresh();
  const first = await box.setup();
  expect(first.code, first.output).toBe(0);
  const before = partUrls(box.values());
  writeFileSync(box.envFile, readFileSync(box.envFile, 'utf8').replace(/^AGENT_DATABASE_URL=.*\n?/m, ''));

  const again = await box.setup();
  expect(again.code, again.output).toBe(0);
  const after = partUrls(box.values());
  for (const part of ['web', 'executor', 'queue'] as const) expect(after[part], part).toBe(before[part]);
  await expectWorking(box.values());
}, 120_000);

test('criterion 8: setting up a second dev database leaves the first one\'s logins working', async () => {
  const first = await setupStack('first');
  boxes.push(first);
  const file = readFileSync(first.envFile, 'utf8');
  const before = await logins(first.dev);

  const second = await setupStack('second');
  boxes.push(second);
  expect(readFileSync(first.envFile, 'utf8')).toBe(file);
  expect(await logins(first.dev)).toBe(before);
  await expectWorking(first.values());
  await expectWorking(second.values());
}, 180_000);
