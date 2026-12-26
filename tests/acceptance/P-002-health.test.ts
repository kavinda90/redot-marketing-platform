// Criteria 5 and 6: which logins /health accepts, and the worker row once the worker runs on its own logins.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SERVER_URL, kill, sql } from './P-001-helpers';
import { beat, password, setupStack, switched, worker, type Stack } from './P-002-helpers';
import { buildApp, closeApps, health, healthOf, startApp } from './health-page';

let stack: Stack;
// A login that may act as web, but is also a member of the agent role.
const both = `rmp_both_test_${randomBytes(4).toString('hex')}`;
const bothPassword = randomBytes(16).toString('hex');

beforeAll(async () => {
  await buildApp();
  stack = await setupStack('health');
  await sql(SERVER_URL, `create role ${both} login password '${bothPassword}'`);
  await sql(SERVER_URL, `grant rmp_web, rmp_agent to ${both}`);
  await sql(SERVER_URL, `alter role ${both} set role rmp_web`);
}, 500_000);

afterAll(async () => {
  await closeApps();
  await stack?.drop();
  await sql(SERVER_URL, `drop role if exists ${both}`);
}, 60_000);

function expectRefused(page: Awaited<ReturnType<typeof health>>) {
  expect(page.status).toBe(200);
  expect(page.rows.database, page.text).toBe('down');
  expect(page.ms).toBeLessThan(5_000);
  expect(page.html).not.toMatch(/postgres(ql)?:\/\/|PrismaClient|permission denied|password authentication|DriverAdapterError/i);
  for (const url of Object.values(stack.urls)) expect(page.html).not.toContain(password(url));
}

describe('criterion 5: only the web login will do', () => {
  test('criterion 5: the web URL gives Database ok', async () => {
    expect((await healthOf(stack.env)).rows.database).toBe('ok');
  }, 60_000);

  test('criterion 5: down when WEB_DATABASE_URL is missing, though the other parts have theirs', async () => {
    expectRefused(await healthOf({ ...stack.env, WEB_DATABASE_URL: '' }));
  }, 60_000);

  test('criterion 5: down when only DATABASE_URL is set', async () => {
    expectRefused(await healthOf({ DATABASE_URL: stack.owner }));
  }, 60_000);

  test.each([
    ['the database owner', () => stack.owner],
    ['the database owner switched to rmp_web', () => switched(stack.owner, 'rmp_web')],
    ['the agent login', () => stack.urls.agent],
    ['the executor login', () => stack.urls.executor],
    ['the queue login', () => stack.urls.queue],
    [
      'a login that is also a member of rmp_agent',
      () => {
        const url = new URL(stack.owner);
        url.username = both;
        url.password = bothPassword;
        return url.toString();
      },
    ],
  ])('criterion 5: down with %s', async (_who, url) => {
    expectRefused(await healthOf({ WEB_DATABASE_URL: url() }));
  }, 60_000);
});

test('criterion 6: /health shows Worker ok once the worker runs with its own URLs', async () => {
  const { app, port } = await startApp(stack.env);
  const proc = worker(stack.env);
  await beat(stack.owner, 0, 15_000, [proc]);
  expect((await health(port)).rows).toEqual({ app: 'ok', database: 'ok', worker: 'ok' });
  await kill(proc);
  await kill(app);
}, 60_000);
