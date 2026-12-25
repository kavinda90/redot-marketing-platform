// Criteria 4 and 5: the worker process, observed through its exit code and the database.
import { afterEach, expect, test } from 'vitest';
import { cleanEnv, killAll, sleep, sql, start } from './P-001-helpers';
import { beat, heartbeats, setupStack, worker, type Stack } from './P-002-helpers';

const stacks: Stack[] = [];

afterEach(async () => {
  await killAll();
  for (const stack of stacks.splice(0)) await stack.drop();
}, 60_000);

// A newly set-up database: the owner URL for looking, and the variables the worker is given.
async function database() {
  const stack = await setupStack('worker');
  stacks.push(stack);
  return stack;
}

test('criterion 4: npm run worker completes a heartbeat within 15 seconds on a newly set-up database', async () => {
  const { owner: url, env } = await database();
  const proc = start('npm', ['run', 'worker'], cleanEnv(env));
  await beat(url, 0, 15_000, [proc]);
}, 40_000);

test('criterion 4: two workers started at once both keep running, with one heartbeat schedule', async () => {
  const { owner: url, env } = await database();
  const both = [worker(env), worker(env)];
  await beat(url, 0, 15_000, both);
  await sleep(5_000);
  for (const proc of both) expect(proc.child.exitCode, proc.output()).toBeNull();
  expect(await sql(url, 'select count(*) from pgboss.schedule')).toBe('1');
  expect(await sql(url, 'select cron from pgboss.schedule')).toBe('* * * * *');
}, 60_000);

test('criterion 4: the schedule goes on completing heartbeats after the first', async () => {
  const { owner: url, env } = await database();
  const proc = worker(env);
  await beat(url, 0, 15_000, [proc]);
  // Let the start-up heartbeat settle, then wait for one that the schedule made.
  await sleep(2_000);
  await beat(url, await heartbeats(url), 130_000, [proc]);
}, 180_000);

test('criterion 4: a restarted worker completes a new heartbeat and keeps one schedule', async () => {
  const { owner: url, env } = await database();
  const first = worker(env);
  await beat(url, 0, 15_000, [first]);
  first.child.kill('SIGTERM');
  await first.exited;
  const before = await heartbeats(url);
  await beat(url, before, 15_000, [worker(env)]);
  expect(await sql(url, 'select count(*) from pgboss.schedule')).toBe('1');
}, 60_000);

test('criterion 5: on SIGTERM the worker exits with code 0 within 10 seconds', async () => {
  const { owner: url, env } = await database();
  const proc = worker(env);
  await beat(url, 0, 15_000, [proc]);
  proc.child.kill('SIGTERM');
  const code = await Promise.race([proc.exited, sleep(10_000).then(() => 'still running')]);
  expect(code, proc.output()).toBe(0);
}, 60_000);

test('criterion 5: without its queue URL the worker exits non-zero and names the variable', async () => {
  const { env } = await database();
  const proc = start('npm', ['run', '--silent', 'worker'], cleanEnv({ ...env, QUEUE_DATABASE_URL: '' }));
  const code = await Promise.race([proc.exited, sleep(20_000).then(() => 'still running')]);
  expect(code, proc.output()).not.toBe('still running');
  expect(code).not.toBe(0);
  expect(proc.output()).toContain('QUEUE_DATABASE_URL');
}, 60_000);
