// P-030: Prisma's command-line tool works when DATABASE_URL has no username.
// "The resolved URL" is datasource.url of prisma.config.ts, loaded in a child process.
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { cleanEnv, copyRepo, createDb, dropDb, put, ROOT, run } from './P-001-helpers';

const cleanups: (() => unknown)[] = [];
let repo = '';

/** A repo copy has no .env, so a developer's own file cannot affect the result. */
function freshCopy() {
  const copy = copyRepo();
  cleanups.push(copy.remove);
  put(
    copy.dir,
    'load-config.mjs',
    "const { default: config } = await import('./prisma.config.ts');\n" +
      "process.stdout.write('\\nRESOLVED=' + JSON.stringify(config.datasource.url) + '\\n');\n",
  );
  return copy.dir;
}

beforeAll(() => {
  repo = freshCopy();
});

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

/** A developer's shell without any libpq settings, plus only what the test gives. */
function controlledEnv(extra: Record<string, string>) {
  const env = cleanEnv();
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  return { ...env, ...extra };
}

async function load(extra: Record<string, string>, dir = repo) {
  const { code, output } = await run('node', ['--import', 'tsx', 'load-config.mjs'], controlledEnv(extra), dir);
  expect(code, 'loading prisma.config.ts failed').toBe(0);
  const line = /^RESOLVED=(.*)$/m.exec(output);
  expect(line, 'the config did not load to the end').not.toBeNull();
  return { url: JSON.parse(line![1]!) as string, printed: output.replace(line![0], '') };
}

/** Everything but the username must be as it was. */
function expectOnlyUsernameAdded(resolved: string, given: string, username: string) {
  const after = new URL(resolved);
  const before = new URL(given);
  expect(decodeURIComponent(after.username)).toBe(username);
  for (const part of ['protocol', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    expect(after[part], part).toBe(before[part]);
  }
}

test('criterion 1: prisma db pull with no username exits 0 and leaves the committed schema unchanged', async () => {
  const db = await createDb('nouser');
  cleanups.push(() => dropDb(db.name));
  const migrated = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: db.url }));
  expect(migrated.code, migrated.output).toBe(0);

  const url = new URL(db.url);
  // With no username in the test URL, psql takes PGUSER before the operating system user.
  const username = decodeURIComponent(url.username) || process.env.PGUSER || userInfo().username;
  url.username = '';

  const dir = freshCopy();
  const pulled = await run('node_modules/.bin/prisma', ['db', 'pull'], controlledEnv({ DATABASE_URL: url.href, PGUSER: username }), dir);
  // The output is not attached: it could name the password.
  expect(pulled.code, /P\d{4}[^\n]*/.exec(pulled.output)?.[0] ?? 'prisma db pull failed').toBe(0);
  const committed = readFileSync(join(ROOT, 'prisma', 'schema.prisma'), 'utf8');
  expect(committed).toMatch(/model clients\b/);
  expect(readFileSync(join(dir, 'prisma', 'schema.prisma'), 'utf8')).toBe(committed);
}, 120_000);

describe('criterion 2: with no username, PGUSER is used and nothing else changes', () => {
  test.each([
    'postgres://localhost/rmp_dev',
    'postgresql://db.example.test:6543/rmp_dev?schema=public&sslmode=require',
    'postgres://:p%40ss%3Aw%2Frd@127.0.0.1:5433/rmp_dev?connect_timeout=5',
    'postgres://[::1]:5432/rmp_dev',
  ])('criterion 2: %s', async (given) => {
    const { url } = await load({ DATABASE_URL: given, PGUSER: 'pg_someone' });
    expectOnlyUsernameAdded(url, given, 'pg_someone');
  });

  test('criterion 2: a URL that comes from the env file gets the username too', async () => {
    const dir = freshCopy();
    const given = 'postgres://localhost:5999/from_env_file';
    put(dir, '.env', `DATABASE_URL=${given}\n`);
    const { url } = await load({ PGUSER: 'pg_someone' }, dir);
    expectOnlyUsernameAdded(url, given, 'pg_someone');
  });
});

describe('criterion 3: with no username and no PGUSER, the operating system user is used', () => {
  test.each<[string, Record<string, string>]>([
    ['unset', {}],
    ['empty', { PGUSER: '' }],
  ])('criterion 3: PGUSER %s', async (_name, pg) => {
    const given = 'postgres://localhost:5432/rmp_dev';
    // USER is not the source: psql asks the operating system.
    const { url } = await load({ DATABASE_URL: given, USER: 'not_the_os_user', LOGNAME: 'not_the_os_user', ...pg });
    expectOnlyUsernameAdded(url, given, userInfo().username);
  });
});

test.each(['a@b:c/d%41', 'first last?#[x]', 'jos\u00e9\\admin'])(
  'criterion 4: the special characters in username %s are encoded and the host is unchanged',
  async (username) => {
    const given = 'postgres://:secret@db.example.test:6543/rmp_dev?schema=public';
    const { url } = await load({ DATABASE_URL: given, PGUSER: username });
    expectOnlyUsernameAdded(url, given, username);
  },
);

test.each([
  'postgres://alice@localhost/rmp_dev',
  'postgresql://a%40b:p%40ss@LOCALHOST:5432/rmp_dev?schema=public&application_name=a%20b',
])('criterion 5: a URL with a username is passed on exactly as given: %s', async (given) => {
  const { url } = await load({ DATABASE_URL: given, PGUSER: 'pg_someone' });
  expect(url).toBe(given);
});

describe('criterion 6: a URL with a user query parameter is passed on exactly as given', () => {
  test.each([
    'postgres://localhost/rmp_dev?user=alice',
    'postgres://:secret@localhost:5432/rmp_dev?schema=public&user=alice',
  ])('criterion 6: %s', async (given) => {
    expect((await load({ DATABASE_URL: given, PGUSER: 'pg_someone' })).url).toBe(given);
    expect((await load({ DATABASE_URL: given })).url).toBe(given);
  });
});

test.each([
  'not a url s3cret-value',
  'localhost/rmp_dev?password=s3cret-value',
  'postgres://:s3cret-value@localhost:notaport/rmp_dev',
])('criterion 7: an invalid URL is passed on as given, without throwing or printing it: %s', async (given) => {
  const { url, printed } = await load({ DATABASE_URL: given, PGUSER: 'pg_someone' });
  expect(url).toBe(given);
  expect(printed).not.toContain('s3cret-value');
});

describe('criterion 8: without DATABASE_URL the resolved URL is empty and prisma generate works', () => {
  test.each<[string, Record<string, string>]>([
    ['missing', {}],
    ['empty', { DATABASE_URL: '' }],
  ])('criterion 8: DATABASE_URL %s', async (_name, env) => {
    const extra = { PGUSER: 'pg_someone', ...env };
    expect((await load(extra)).url).toBe('');
    const dir = freshCopy();
    const generated = await run('node_modules/.bin/prisma', ['generate'], controlledEnv(extra), dir);
    expect(generated.code, generated.output).toBe(0);
  }, 90_000);
});
