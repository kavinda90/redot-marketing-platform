// Not shared with the acceptance helpers: importing them would type check them against Next's ProcessEnv.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { afterEach, expect, test } from 'vitest';

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const server = new URL(process.env.DATABASE_URL || 'postgres://localhost/postgres');
server.pathname = '/postgres';
const sql = (query: string) => execFileSync('psql', [server.toString(), '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query]);

test('SIGTERM during startup exits with code 0', async () => {
  const name = `rmp_shutdown_test_${randomBytes(4).toString('hex')}`;
  sql(`create database ${name}`);
  cleanups.push(() => sql(`drop database if exists ${name} with (force)`));
  const target = new URL(server);
  target.pathname = `/${name}`;

  // A proxy in front of Postgres that holds the first connection until the worker has been
  // signalled, so the signal always lands while start-up is still waiting for the database.
  let signal = () => {};
  let held = false;
  const sockets: Socket[] = [];
  const proxy = createServer((client) => {
    const upstream = connect(Number(target.port || 5432), target.hostname);
    sockets.push(client, upstream);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    const forward = () => client.pipe(upstream).pipe(client);
    if (held) return void forward();
    held = true;
    signal();
    setTimeout(forward, 500);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  });

  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((proxy.address() as AddressInfo).port);
  const worker: ChildProcess = spawn('node', ['--import', 'tsx', 'src/worker/index.ts'], {
    env: {
      ...process.env,
      QUEUE_DATABASE_URL: url.toString(),
      AGENT_DATABASE_URL: url.toString(),
      EXECUTOR_DATABASE_URL: url.toString(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanups.push(() => worker.kill('SIGKILL'));
  let output = '';
  worker.stdout?.on('data', (chunk) => (output += chunk));
  worker.stderr?.on('data', (chunk) => (output += chunk));
  signal = () => void worker.kill('SIGTERM');

  const code = await new Promise((resolve) => {
    worker.on('close', resolve);
    setTimeout(() => resolve('still running'), 10_000).unref();
  });
  expect(held, output).toBe(true);
  expect(code, output).toBe(0);
}, 40_000);
