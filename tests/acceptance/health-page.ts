// Shared by the health tests: the built app, its /health page read over HTTP, and stand-in servers.
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { expect } from 'vitest';
import { BLANK, ROOT, cleanEnv, freePort, kill, killAll, run, start, until } from './P-001-helpers';

const servers: { server: Server; sockets: Set<Socket> }[] = [];

export async function buildApp() {
  const build = await run('npm', ['run', 'build'], cleanEnv(BLANK), ROOT, 400_000);
  expect(build.code, `npm run build without any database URL failed:\n${build.output}`).toBe(0);
}

export async function closeApps() {
  await killAll();
  for (const { server, sockets } of servers.splice(0)) {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}

/** Starts the built app with only the database variables given. */
export async function startApp(database: Record<string, string>) {
  const port = await freePort();
  const app = start('npm', ['start'], cleanEnv({ ...BLANK, ...database, PORT: String(port) }));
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

export async function health(port: number) {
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

export async function healthOf(database: Record<string, string>) {
  const { app, port } = await startApp(database);
  try {
    return await health(port);
  } finally {
    await kill(app);
  }
}

export async function listen(onConnection: (socket: Socket, sockets: Set<Socket>) => void) {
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

export const secretUrl = (port: number) => `postgres://sentineluser:SENTINELpw@127.0.0.1:${port}/sentineldb`;

export function expectDown(page: Awaited<ReturnType<typeof health>>) {
  expect(page.status).toBe(200);
  expect(page.rows, page.text).toEqual({ app: 'ok', database: 'down', worker: 'unknown' });
  expect(page.ms).toBeLessThan(5_000);
  expect(page.html).not.toMatch(/sentinel|postgres(ql)?:\/\/|ECONNREFUSED|ECONNRESET|PrismaClient|does not exist/i);
}
