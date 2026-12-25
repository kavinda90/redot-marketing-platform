// Criteria 4 and 5: the worker process, observed through its exit code and the database.
import { afterEach, expect, test } from 'vitest';
import { cleanEnv, createDb, dropDb, killAll, sleep, sql, start, until, type Proc } from './P-001-helpers';

const databases: string[] = [];

afterEach(async () => {
  await killAll();
  for (const name of databases.splice(0)) await dropDb(name);
}, 60_000);

async function database() {
  const db = await createDb('worker');
  databases.push(db.name);
  return db.url;
}

// Started without npm or a shell in between, so signals and exit codes are the worker's own.
const worker = (url: string) => start('node', ['--import', 'tsx', 'src/worker/index.ts'], cleanEnv({ DATABASE_URL: url }));

// pg-boss keeps its own bookkeeping jobs under names starting with __pgboss.
const heartbeats = async (url: string) =>
  Number(await sql(url, "select count(*) from pgboss.job where state = 'completed' and name not like '\\_\\_pgboss%'").catch(() => '0'));

async function beat(url: string, more: number, ms: number, procs: Proc[]) {
  await until('a completed heartbeat', ms, async () => {
    for (const proc of procs) {
      if (proc.child.exitCode !== null) throw new Error(`The worker exited:\n${proc.output()}`);
    }
    return (await heartbeats(url)) > more;
  });
}

test('criterion 4: npm run worker completes a heartbeat within 15 seconds on an empty database', async () => {
  const url = await database();
  const proc = start('npm', ['run', 'worker'], cleanEnv({ DATABASE_URL: url }));
  await beat(url, 0, 15_000, [proc]);
}, 40_000);

test('criterion 4: two workers started at once both keep running, with one heartbeat schedule', async () => {
  const url = await database();
  const both = [worker(url), worker(url)];
  await beat(url, 0, 15_000, both);
  await sleep(5_000);
  for (const proc of both) expect(proc.child.exitCode, proc.output()).toBeNull();
  expect(await sql(url, 'select count(*) from pgboss.schedule')).toBe('1');
  expect(await sql(url, 'select cron from pgboss.schedule')).toBe('* * * * *');
}, 60_000);

test('criterion 4: the schedule goes on completing heartbeats after the first', async () => {
  const url = await database();
  const proc = worker(url);
  await beat(url, 0, 15_000, [proc]);
  // Let the start-up heartbeat settle, then wait for one that the schedule made.
  await sleep(2_000);
  await beat(url, await heartbeats(url), 130_000, [proc]);
}, 180_000);

test('criterion 4: a restarted worker completes a new heartbeat and keeps one schedule', async () => {
  const url = await database();
  const first = worker(url);
  await beat(url, 0, 15_000, [first]);
  first.child.kill('SIGTERM');
  await first.exited;
  const before = await heartbeats(url);
  await beat(url, before, 15_000, [worker(url)]);
  expect(await sql(url, 'select count(*) from pgboss.schedule')).toBe('1');
}, 60_000);

test('criterion 5: on SIGTERM the worker exits with code 0 within 10 seconds', async () => {
  const url = await database();
  const proc = worker(url);
  await beat(url, 0, 15_000, [proc]);
  proc.child.kill('SIGTERM');
  const code = await Promise.race([proc.exited, sleep(10_000).then(() => 'still running')]);
  expect(code, proc.output()).toBe(0);
}, 60_000);

test('criterion 5: without DATABASE_URL the worker exits non-zero and names the variable', async () => {
  // Empty rather than unset, so that a developer's own env file cannot fill it in.
  const proc = start('npm', ['run', '--silent', 'worker'], cleanEnv({ DATABASE_URL: '' }));
  const code = await Promise.race([proc.exited, sleep(20_000).then(() => 'still running')]);
  expect(code, proc.output()).not.toBe('still running');
  expect(code).not.toBe(0);
  expect(proc.output()).toContain('DATABASE_URL');
}, 30_000);
