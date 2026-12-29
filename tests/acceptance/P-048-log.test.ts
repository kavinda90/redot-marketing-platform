// P-048 criteria 1 to 5 and 8: no login password reaches the database server's log.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { connect } from '../../scripts/logins.mjs';
import { PARTS, ROOT } from './P-001-helpers';
import {
  cluster, connects, expectRefused, passwords, prepare, prepareEnv, secret,
  type Cluster, type Database, type Passwords,
} from './P-047-helpers';

let server: Cluster;

beforeAll(async () => {
  server = await cluster();
}, 120_000);
afterAll(() => server?.stop());
afterEach(async () => {
  await server.set('log_statement');
  await server.set('password_encryption');
});

/** What the server logs while `work` runs. */
async function logged(work: () => Promise<unknown>) {
  const before = server.log().length;
  await work();
  return server.log().slice(before);
}

function expectNoPassword(log: string, given: Passwords) {
  // Not toContain: its failure message would print the whole log.
  for (const part of PARTS) expect(log.includes(given[part]), `the ${part} password is in the server log`).toBe(false);
}

async function prepareOk(database: Database, given: Passwords) {
  const result = await prepare(prepareEnv(database, given));
  expect(result.code, result.output).toBe(0);
}

test('criterion 1: with log_statement=all, a successful prepare leaves no password in the server log', async () => {
  const database = await server.database();
  const given = passwords();
  await server.set('log_statement', 'all');
  const log = await logged(() => prepareOk(database, given));
  for (const part of PARTS) expect(log.includes(`alter role "${database.name}_${part}"`), `${part}: statement logged`).toBe(true);
  expectNoPassword(log, given);
}, 120_000);

test('criterion 2: with default log settings, a failed password change leaves no password in the server log', async () => {
  const database = await server.database();
  const given = passwords();
  // Made by the superuser, so the owner may not alter it.
  await server.admin(`create role "${database.name}_web"`);
  const log = await logged(async () => expectRefused(await prepare(prepareEnv(database, given))));
  expect(log.includes(`alter role "${database.name}_web"`), 'the failed statement is logged').toBe(true);
  expectNoPassword(log, given);
}, 120_000);

const stored = (database: Database, part: string) =>
  server.admin(`select rolpassword from pg_authid where rolname = '${database.name}_${part}'`);

async function expectPasswords(database: Database, works: Passwords, fails: Passwords) {
  for (const part of PARTS) {
    expect((await stored(database, part)).startsWith('SCRAM-SHA-256$'), `${part}: stored form`).toBe(true);
    expect(await connects(database.login(part, works[part])), `${part}: given password`).toBe(true);
    expect(await connects(database.login(part, fails[part])), `${part}: wrong password`).toBe(false);
  }
}

async function changesPasswords() {
  const database = await server.database();
  const first = passwords();
  await prepareOk(database, first);
  await expectPasswords(database, first, passwords());
  const second = passwords();
  await prepareOk(database, second);
  await expectPasswords(database, second, first);
  await prepareOk(database, second);
  await expectPasswords(database, second, first);
}

test('criterion 3: each login connects with its given password only, also after a change and a rerun', changesPasswords, 180_000);

test('criterion 4: criterion 3 holds with password_encryption=md5, and the stored value is SCRAM', async () => {
  await server.set('password_encryption', 'md5');
  await changesPasswords();
}, 180_000);

test('criterion 5: two logins given the same password through makeLogin get different stored values', async () => {
  const database = await server.database();
  await prepareOk(database, passwords()); // the shared roles that makeLogin grants
  const postgres = connect(new URL(database.ownerUrl), 'The test could not reach its server.');
  const password = secret('same');
  for (const login of ['one', 'two']) postgres.makeLogin('web', `${database.name}_${login}`, password);
  const one = await stored(database, 'one');
  const two = await stored(database, 'two');
  expect(one.startsWith('SCRAM-SHA-256$')).toBe(true);
  expect(two.startsWith('SCRAM-SHA-256$')).toBe(true);
  const salt = (value: string) => value.split('$')[1];
  expect(salt(two)).not.toBe(salt(one));
}, 120_000);

// The rest of criterion 8 is the existing P-002 and P-047 tests, run unchanged.
test('criterion 8: the login code needs no installed package', () => {
  const source = readFileSync(join(ROOT, 'scripts/logins.mjs'), 'utf8');
  const imported = [...source.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  expect(imported.filter((name) => !name.startsWith('node:'))).toEqual([]);
});
