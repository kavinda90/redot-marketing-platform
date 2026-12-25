// Criteria 1-3: the built app's /health page, read over HTTP.
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { cleanEnv, freePort, kill, sql, start, until, withDatabase, type Proc } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { buildApp, closeApps, expectDown, health, healthOf, listen, secretUrl, startApp } from './health-page';

const stacks: Stack[] = [];

async function database(label: string) {
  const stack = await setupStack(label);
  stacks.push(stack);
  return stack;
}

beforeAll(buildApp, 420_000);

afterAll(async () => {
  await closeApps();
  for (const stack of stacks) await stack.drop();
}, 60_000);

test('criterion 1: after a build without DATABASE_URL, npm start serves /health with App, Database and Worker rows', async () => {
  const stack = await database('page');
  const page = await healthOf(stack.env);
  expect(page.status).toBe(200);
  expect(page.rows, page.text).toMatchObject({ app: 'ok', database: 'ok' });
  expect(page.rows.worker, page.text).toBeDefined();
}, 60_000);

describe('criterion 2: the database row', () => {
  test('criterion 2: is down, with no connection string or raw error, when the database refuses', async () => {
    expectDown(await healthOf({ WEB_DATABASE_URL: secretUrl(await freePort()) }));
  }, 60_000);

  test('criterion 2: is down when the named database does not exist', async () => {
    const stack = await database('missing');
    expectDown(await healthOf({ WEB_DATABASE_URL: withDatabase(stack.urls.web, 'sentinel_missing_test_db') }));
  }, 60_000);

  test('criterion 2: is down within 5 seconds when the server accepts and never answers', async () => {
    expectDown(await healthOf({ WEB_DATABASE_URL: secretUrl(await listen(() => {})) }));
  }, 60_000);

  test('criterion 2: is down within 5 seconds when an open connection stops answering queries', async () => {
    const { urls } = await database('frozen');
    const target = new URL(urls.web);
    let frozen = false;
    const port = await listen((client, sockets) => {
      const upstream = connect(Number(target.port || 5432), target.hostname || 'localhost');
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
      client.on('data', (data) => {
        if (!frozen) upstream.write(data);
      });
      upstream.on('data', (data) => {
        if (!frozen) client.write(data);
      });
      client.on('close', () => upstream.destroy());
    });
    const proxied = new URL(urls.web);
    proxied.hostname = '127.0.0.1';
    proxied.port = String(port);
    proxied.searchParams.set('sslmode', 'disable');
    const { app, port: web } = await startApp({ WEB_DATABASE_URL: proxied.toString() });
    expect((await health(web)).rows.database).toBe('ok');
    frozen = true;
    expectDown(await health(web));
    await kill(app);
  }, 60_000);

  test('criterion 2: is down when WEB_DATABASE_URL is missing', async () => {
    expectDown(await healthOf({}));
  }, 60_000);
});

describe('criterion 3: the worker row', () => {
  test('criterion 3: is down when the pgboss schema does not exist', async () => {
    const stack = await database('noboss');
    await sql(stack.owner, 'drop schema if exists pgboss cascade');
    const page = await healthOf(stack.env);
    expect(page.rows, page.text).toEqual({ app: 'ok', database: 'ok', worker: 'down' });
  }, 60_000);

  describe('with a heartbeat on record', () => {
    let url = '';
    let app: Proc;
    let port = 0;

    beforeAll(async () => {
      const stack = await database('beat');
      url = stack.owner;
      ({ app, port } = await startApp(stack.env));
      const worker = start('node', ['--import', 'tsx', 'src/worker/index.ts'], cleanEnv(stack.env));
      await until('a heartbeat', 30_000, async () => {
        if (worker.child.exitCode !== null) throw new Error(`The worker exited:\n${worker.output()}`);
        return Number(await sql(url, "select count(*) from pgboss.job where state = 'completed'").catch(() => '0')) > 0;
      });
      await kill(worker);
    }, 60_000);

    afterAll(async () => {
      if (app) await kill(app);
    });

    const age = (interval: string) =>
      sql(url, `update pgboss.job set completed_on = now() - interval '${interval}' where state = 'completed'`);

    test('criterion 3: is ok when a heartbeat completed in the last 3 minutes', async () => {
      await age('2 minutes 30 seconds');
      expect((await health(port)).rows.worker).toBe('ok');
    }, 30_000);

    test('criterion 3: turns down, without a restart, when the last heartbeat is older than 3 minutes', async () => {
      await age('3 minutes 30 seconds');
      expect((await health(port)).rows).toEqual({ app: 'ok', database: 'ok', worker: 'down' });
    }, 30_000);

    test('criterion 3: a recent heartbeat that failed does not count', async () => {
      await age('0 seconds');
      await sql(url, "update pgboss.job set state = 'failed' where state = 'completed'");
      expect((await health(port)).rows.worker).toBe('down');
    }, 30_000);
  });
});
