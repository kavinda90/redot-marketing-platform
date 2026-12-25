// Criteria 6, 7 and 10: setup, migrations and the Prisma schema. Each test uses its own databases.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import {
  PARTS, ROOT, SERVER_URL, cleanEnv, copyRepo, createDb, dbName, dropDb, freePort, put, run, sql, urlVariable, withDatabase,
} from './P-001-helpers';

const databases: string[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const name of databases.splice(0)) await dropDb(name);
  for (const cleanup of cleanups.splice(0)) cleanup();
}, 60_000);

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'p001-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function database(label: string) {
  const db = await createDb(label);
  databases.push(db.name);
  return db;
}

describe('criterion 6: node scripts/setup.mjs', () => {
  // All four options are always passed, so no real database or env file is touched.
  // The `--` before the script matters: without it Node 22 takes the env-file option for itself and exits.
  function sandbox() {
    const dev = dbName('dev');
    const spare = dbName('spare');
    databases.push(dev, spare);
    const envFile = join(scratch(), 'env');
    const args = ['--', 'scripts/setup.mjs', '--server', SERVER_URL, '--dev-db', dev, '--test-db', spare, '--env-file', envFile];
    return { dev, spare, envFile, setup: () => run('node', args) };
  }

  const exists = async (name: string) => (await sql(SERVER_URL, `select count(*) from pg_database where datname = '${name}'`)) === '1';

  test('criterion 6: creates both databases, migrates the dev one and writes the env file', async () => {
    const { dev, spare, envFile, setup } = sandbox();
    const result = await setup();
    expect(result.code, result.output).toBe(0);
    expect(await exists(dev)).toBe(true);
    expect(await exists(spare)).toBe(true);
    const url = withDatabase(SERVER_URL, dev);
    expect(await sql(url, "select to_regclass('public.clients')")).toBe('clients');
    expect(await sql(url, "select count(*) from meta.migrations m where m::text like '%0001_init.sql%'")).toBe('1');

    const lines = readFileSync(envFile, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
    expect(lines).toHaveLength(5);
    const values = parseEnv(lines.join('\n'));
    const names = ['DATABASE_URL', ...PARTS.map(urlVariable)];
    expect(Object.keys(values).sort(), 'the env file should hold exactly these five variables').toEqual(names.sort());
    for (const name of names) expect(new URL(values[name]!).pathname, name).toBe(`/${dev}`);
  }, 90_000);

  test('criterion 6: a second run succeeds, keeps rows and leaves an existing env file unchanged', async () => {
    const { dev, envFile, setup } = sandbox();
    const first = await setup();
    expect(first.code, first.output).toBe(0);
    const url = withDatabase(SERVER_URL, dev);
    await sql(url, "insert into clients (name, timezone, currency) values ('Kept', 'UTC', 'USD')");
    const edited = `${readFileSync(envFile, 'utf8')}\n# edited by hand\nEXTRA=1\n`;
    writeFileSync(envFile, edited);

    const again = await setup();
    expect(again.code, again.output).toBe(0);
    expect(await sql(url, 'select name from clients')).toBe('Kept');
    expect(readFileSync(envFile, 'utf8')).toBe(edited);
  }, 120_000);

  test('criterion 6: creates the missing database when only one exists', async () => {
    const { dev, spare, setup } = sandbox();
    await sql(SERVER_URL, `create database ${dev}`);
    const result = await setup();
    expect(result.code, result.output).toBe(0);
    expect(await exists(spare)).toBe(true);
    expect(await sql(withDatabase(SERVER_URL, dev), "select to_regclass('public.clients')")).toBe('clients');
  }, 90_000);

  test('criterion 6: exits non-zero with a clear message and no password when Postgres is unreachable', async () => {
    const server = `postgres://someone:SENTINELpw@127.0.0.1:${await freePort()}/postgres`;
    const envFile = join(scratch(), 'env');
    const result = await run('node', [
      '--', 'scripts/setup.mjs', '--server', server, '--dev-db', dbName('dev'), '--test-db', dbName('spare'), '--env-file', envFile,
    ]);
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/postgres/i);
    expect(result.output).toMatch(/connect|reach|running|refused/i);
    expect(result.output).not.toContain('SENTINELpw');
    expect(result.output).not.toMatch(/\n\s+at .+:\d+:\d+/);
  }, 60_000);

  test('criterion 6: npm run setup installs and then runs the setup script', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts.setup).toBe('npm ci && node scripts/setup.mjs');
  });
});

describe('criterion 7: db/migrate.sh', () => {
  // A copy of the script beside made-up migrations, so that order and failure can be controlled.
  async function sandbox() {
    const script = join(ROOT, 'db', 'migrate.sh');
    expect(existsSync(script), 'db/migrate.sh is missing').toBe(true);
    const dir = scratch();
    mkdirSync(join(dir, 'db', 'migrations'), { recursive: true });
    copyFileSync(script, join(dir, 'db', 'migrate.sh'));
    const { url } = await database('migrate');
    return {
      url,
      add: (name: string, body: string) => put(dir, `db/migrations/${name}`, body),
      migrate: () => run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: url }), dir),
      records: async (name: string) => Number(await sql(url, `select count(*) from meta.migrations m where m::text like '%${name}%'`)),
    };
  }

  test('criterion 7: applies each migration once, in order, including ones added later', async () => {
    const { url, add, migrate, records } = await sandbox();
    add('0010_third.sql', "insert into public.log (step) values ('third');");
    add('0002_second.sql', "insert into public.log (step) values ('second');");
    add('0001_first.sql', "create table public.log (id serial, step text); insert into public.log (step) values ('first');");
    for (let i = 0; i < 2; i += 1) {
      const result = await migrate();
      expect(result.code, result.output).toBe(0);
    }
    add('0011_fourth.sql', "insert into public.log (step) values ('fourth');");
    const later = await migrate();
    expect(later.code, later.output).toBe(0);
    expect(await sql(url, "select string_agg(step, ',' order by id) from public.log")).toBe('first,second,third,fourth');
    for (const name of ['0001_first.sql', '0002_second.sql', '0010_third.sql', '0011_fourth.sql']) expect(await records(name)).toBe(1);
  }, 90_000);

  test.each([
    ['part way through', 'create table public.half (id int); select 1/0;'],
    ['only at commit', 'create table public.half (id int unique deferrable initially deferred); insert into public.half values (1), (1);'],
  ])('criterion 7: a migration that fails %s leaves no changes and no record', async (_when, broken) => {
    const { url, add, migrate, records } = await sandbox();
    add('0001_good.sql', 'create table public.good (id int);');
    add('0002_broken.sql', broken);
    add('0003_after.sql', 'create table public.after_broken (id int);');
    expect((await migrate()).code).not.toBe(0);
    expect(await sql(url, "select to_regclass('public.good')")).toBe('good');
    expect(await sql(url, "select to_regclass('public.half')")).toBe('');
    expect(await sql(url, "select to_regclass('public.after_broken')")).toBe('');
    expect(await records('0001_good.sql')).toBe(1);
    expect(await records('0002_broken.sql')).toBe(0);
    expect(await records('0003_after.sql')).toBe(0);

    add('0002_broken.sql', 'create table public.half (id int);');
    const fixed = await migrate();
    expect(fixed.code, fixed.output).toBe(0);
    expect(await records('0002_broken.sql')).toBe(1);
  }, 90_000);
});

test('criterion 10: prisma db pull on a freshly migrated database leaves the committed schema unchanged', async () => {
  const committed = join(ROOT, 'prisma', 'schema.prisma');
  expect(existsSync(committed), 'prisma/schema.prisma is missing').toBe(true);
  const { url } = await database('pull');
  const migrated = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: url }));
  expect(migrated.code, migrated.output).toBe(0);
  // Pull into a copy, so the committed file is never rewritten.
  const copy = copyRepo();
  cleanups.push(copy.remove);
  const pulled = await run('node_modules/.bin/prisma', ['db', 'pull'], cleanEnv({ DATABASE_URL: url }), copy.dir);
  expect(pulled.code, pulled.output).toBe(0);
  const before = readFileSync(committed, 'utf8');
  expect(before).toMatch(/model clients\b/);
  expect(readFileSync(join(copy.dir, 'prisma', 'schema.prisma'), 'utf8')).toBe(before);
}, 120_000);
