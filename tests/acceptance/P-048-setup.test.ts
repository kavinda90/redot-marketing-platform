// P-048 criteria 6 and 7: setup.mjs remakes a missing login from the password in a saved URL.
// Its own private server: setup runs as a superuser, who would then own the shared roles.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { ROOT, dbName, run } from './P-001-helpers';
import { cluster, connects, expectRefused, hostEnv, secret, type Cluster } from './P-047-helpers';

let server: Cluster;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'p048-'));
  server = await cluster();
}, 120_000);
afterAll(() => {
  server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Percent-encodes everything a URL or an env file could read differently. */
const encoded = (text: string) => encodeURIComponent(text).replaceAll("'", '%27');

/** Runs setup with an env file that already holds a web URL for a login that does not exist. */
async function setupFromSaved(password: string) {
  const dev = dbName('dev');
  const login = `${dev}_web`;
  const envFile = join(dir, dev);
  const url = server.url(login, encoded(password), dev);
  writeFileSync(envFile, `WEB_DATABASE_URL=${url}\n`, { mode: 0o600 });
  const result = await run(
    process.execPath,
    ['--', 'scripts/setup.mjs', '--server', server.adminUrl, '--dev-db', dev, '--test-db', dbName('spare'), '--env-file', envFile],
    hostEnv(),
    ROOT,
    90_000,
  );
  const exists = async () => (await server.admin(`select count(*) from pg_roles where rolname = '${login}'`)) === '1';
  return { result, url, exists, wrong: server.url(login, secret('wrong'), dev) };
}

test.each([
  ['quotes', `it's"quoted"`],
  ['spaces', ' two  words '],
  ['@', 'at@sign@'],
  ['$', 'cost$4096:$$'],
  ['a backslash', String.raw`back\slash\'\\`],
])('criterion 6: setup remakes a login whose saved password has %s, and it connects', async (_name, odd) => {
  const { result, url, exists, wrong } = await setupFromSaved(`${odd}${secret('saved')}${odd}`);
  expect(result.code, result.output).toBe(0);
  expect(await exists()).toBe(true);
  expect(await connects(url), 'the saved password').toBe(true);
  expect(await connects(wrong), 'a wrong password').toBe(false);
}, 120_000);

test.each([
  ['an accented letter', 'é'],
  ['a no-break space', '\u00a0'],
  ['an emoji', '🔑'],
])('criterion 7: a saved password with %s is refused, not shown, and makes no login', async (_name, odd) => {
  const marker = secret('nonascii');
  const password = `${marker}${odd}`;
  const { result, exists } = await setupFromSaved(password);
  expectRefused(result);
  expect(result.output).toMatch(/ASCII/);
  for (const text of [marker, password, encoded(password)]) expect(result.output).not.toContain(text);
  expect(await exists()).toBe(false);
}, 120_000);
