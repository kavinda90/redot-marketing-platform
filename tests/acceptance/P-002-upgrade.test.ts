// Criterion 9: upgrading a database the P-001 worker used, and rebuilding a test database again and again.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PgBoss } from 'pg-boss';
import { afterEach, expect, test } from 'vitest';
import { ROOT, cleanEnv, createDb, dropDb, killAll, run, sql } from './P-001-helpers';
import { beat, sandbox, setupStack, worker } from './P-002-helpers';

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  await killAll();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const schemaOwner = (url: string) => sql(url, "select nspowner::regrole::text from pg_namespace where nspname = 'pgboss'");

test('criterion 9: the migration works on a database where the P-001 worker has already run', async () => {
  const db = await createDb('upgrade');
  cleanups.push(() => dropDb(db.name));

  // The database as P-001 left it: only the first migration, and pg-boss run by the owner.
  const old = mkdtempSync(join(tmpdir(), 'p002-old-'));
  cleanups.push(() => rmSync(old, { recursive: true, force: true }));
  mkdirSync(join(old, 'db', 'migrations'), { recursive: true });
  for (const file of ['db/migrate.sh', 'db/migrations/0001_init.sql']) copyFileSync(join(ROOT, file), join(old, file));
  const migrated = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: db.url }), old);
  expect(migrated.code, migrated.output).toBe(0);
  const boss = new PgBoss(db.url);
  await boss.start();
  await boss.createQueue('heartbeat');
  await boss.schedule('heartbeat', '* * * * *');
  await boss.send('heartbeat');
  await boss.stop();

  const stack = await setupStack('upgrade', sandbox('upgrade', db.name));
  cleanups.push(stack.drop);
  expect(await schemaOwner(stack.owner)).toBe('rmp_queue');
  await beat(stack.owner, 0, 15_000, [worker(stack.env)]);
}, 120_000);

test('criterion 9: npm run test:db passes twice in a row', async () => {
  const db = await createDb('twice');
  cleanups.push(() => dropDb(db.name));
  for (const attempt of ['first', 'second']) {
    const result = await run('npm', ['run', 'test:db'], cleanEnv({ DATABASE_URL: db.url }));
    expect(result.code, `${attempt} run:\n${result.output}`).toBe(0);
  }
  expect(await schemaOwner(db.url)).toBe('rmp_queue');
}, 120_000);
