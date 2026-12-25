// Criteria 1-3: the built app's /health page, read over HTTP.
import { existsSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  ROOT, SERVER_URL, cleanEnv, createDb, dropDb, freePort, kill, killAll, run, sql, start, until, withDatabase, type Proc,
} from './P-001-helpers';

const databases: string[] = [];
const servers: { server: Server; sockets: Set<Socket> }[] = [];

async function database(label: string) {
  const db = await createDb(label);
  databases.push(db.name);
  return db;
}

// An empty value stops Next filling the variable in from a developer's own env file.
function noDatabase(): Record<string, string> {
  return existsSync(join(ROOT, '.env')) ? { DATABASE_URL: '' } : {};
}

beforeAll(async () => {
  const build = await run('npm', ['run', 'build'], cleanEnv(noDatabase()), ROOT, 280_000);
  expect(build.code, `npm run build without DATABASE_URL failed:\n${build.output}`).toBe(0);
}, 300_000);

afterAll(async () => {
  await killAll();
  for (const { server, sockets } of servers) {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
  for (const name of databases) await dropDb(name);
}, 60_000);

async function startApp(url?: string) {
  const port = await freePort();
  const env = url === undefined ? noDatabase() : { DATABASE_URL: url };
  const app = start('npm', ['start'], cleanEnv({ ...env, PORT: String(port) }));
  await until('the app to listen', 30_000, () => {
    if (app.child.exitCode !== null) throw new Error(`npm start exited:\n${app.output()}`);
    return new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
  });
  return { app, port };
}

async function health(port: number) {
  const began = Date.now();
  const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(15_000) });
  const html = await response.text();
  const ms = Date.now() - began;
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  // Each row is the part's name followed by its status.
  const row = (name: string) => new RegExp(`\\b${name}\\b[^A-Za-z]{0,10}(ok|down|unknown)\\b`, 'i').exec(text)?.[1]?.toLowerCase();
  return { status: response.status, html, text, ms, rows: { app: row('App'), database: row('Database'), worker: row('Worker') } };
}

async function healthOf(url: string | undefined) {
  const { app, port } = await startApp(url);
  try {
    return await health(port);
  } finally {
    await kill(app);
  }
}

async function listen(onConnection: (socket: Socket, sockets: Set<Socket>) => void) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    onConnection(socket, sockets);
  });
  servers.push({ server, sockets });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const secretUrl = (port: number) => `postgres://sentineluser:SENTINELpw@127.0.0.1:${port}/sentineldb`;

function expectDown(page: Awaited<ReturnType<typeof health>>) {
  expect(page.status).toBe(200);
  expect(page.rows, page.text).toEqual({ app: 'ok', database: 'down', worker: 'unknown' });
  expect(page.ms).toBeLessThan(5_000);
  expect(page.html).not.toMatch(/sentinel|postgres(ql)?:\/\/|ECONNREFUSED|ECONNRESET|PrismaClient|does not exist/i);
}

test('criterion 1: after a build without DATABASE_URL, npm start serves /health with App, Database and Worker rows', async () => {
  const db = await database('page');
  const page = await healthOf(db.url);
  expect(page.status).toBe(200);
  expect(page.rows, page.text).toMatchObject({ app: 'ok', database: 'ok' });
  expect(page.rows.worker, page.text).toBeDefined();
}, 60_000);

describe('criterion 2: the database row', () => {
  test('criterion 2: is down, with no connection string or raw error, when the database refuses', async () => {
    expectDown(await healthOf(secretUrl(await freePort())));
  }, 60_000);

  test('criterion 2: is down when the named database does not exist', async () => {
    expectDown(await healthOf(withDatabase(SERVER_URL, 'sentinel_missing_test_db')));
  }, 60_000);

  test('criterion 2: is down within 5 seconds when the server accepts and never answers', async () => {
    expectDown(await healthOf(secretUrl(await listen(() => {}))));
  }, 60_000);

  test('criterion 2: is down within 5 seconds when an open connection stops answering queries', async () => {
    const db = await database('frozen');
    const target = new URL(db.url);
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
    const proxied = new URL(db.url);
    proxied.hostname = '127.0.0.1';
    proxied.port = String(port);
    proxied.searchParams.set('sslmode', 'disable');
    const { app, port: web } = await startApp(proxied.toString());
    expect((await health(web)).rows.database).toBe('ok');
    frozen = true;
    expectDown(await health(web));
    await kill(app);
  }, 60_000);

  test('criterion 2: is down when DATABASE_URL is missing', async () => {
    expectDown(await healthOf(undefined));
  }, 60_000);
});

describe('criterion 3: the worker row', () => {
  test('criterion 3: is down when the pgboss schema does not exist', async () => {
    const db = await database('noboss');
    const page = await healthOf(db.url);
    expect(page.rows, page.text).toEqual({ app: 'ok', database: 'ok', worker: 'down' });
  }, 60_000);

  describe('with a heartbeat on record', () => {
    let url = '';
    let app: Proc;
    let port = 0;

    beforeAll(async () => {
      url = (await database('beat')).url;
      ({ app, port } = await startApp(url));
      const worker = start('node', ['--import', 'tsx', 'src/worker/index.ts'], cleanEnv({ DATABASE_URL: url }));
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
