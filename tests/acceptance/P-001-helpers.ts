// Shared by the P-001 tests: throwaway databases, child processes and repo copies.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

export const PARTS = ['web', 'agent', 'executor', 'queue'] as const;
export type Part = (typeof PARTS)[number];
export const urlVariable = (part: Part) => `${part.toUpperCase()}_DATABASE_URL`;

/** All five database variables, empty. Empty rather than unset, so that a developer's own env file cannot fill them in. */
export const BLANK: Record<string, string> = Object.fromEntries(
  ['DATABASE_URL', ...PARTS.map(urlVariable)].map((name) => [name, '']),
);

/** A developer's shell: nothing Vitest added, and no database URL unless given. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(VITEST.*|NODE_ENV|TEST|DEV|PROD|MODE|BASE_URL|SSR|(WEB_|AGENT_|EXECUTOR_|QUEUE_)?DATABASE_URL|PORT|NODE_TEST_CONTEXT)$/.test(key)) delete env[key];
  }
  return { ...env, NEXT_TELEMETRY_DISABLED: '1', ...extra } as NodeJS.ProcessEnv;
}

export interface Proc {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

const running = new Set<Proc>();

export function start(command: string, args: string[], env = cleanEnv(), cwd = ROOT): Proc {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  const exited = new Promise<number | null>((resolve) => {
    child.on('error', (error) => {
      output += String(error);
      resolve(127);
    });
    child.on('close', (code) => resolve(code));
  });
  const proc = { child, output: () => output, exited };
  running.add(proc);
  void exited.then(() => running.delete(proc));
  return proc;
}

/** Kills the whole process group, so nothing is left behind by npm. */
export function kill(proc: Proc): Promise<number | null> {
  try {
    if (proc.child.pid) process.kill(-proc.child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
  return proc.exited;
}

export const killAll = () => Promise.all([...running].map(kill));

export async function run(command: string, args: string[], env = cleanEnv(), cwd = ROOT, ms = 120_000) {
  const proc = start(command, args, env, cwd);
  const timer = setTimeout(() => void kill(proc), ms);
  const code = await proc.exited;
  clearTimeout(timer);
  return { code, output: proc.output() };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what: string, ms: number, probe: () => Promise<boolean> | boolean) {
  const end = Date.now() + ms;
  while (!(await probe())) {
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
    await sleep(200);
  }
}

// ---------------------------------------------------------------- databases
export function withDatabase(url: string, name: string) {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

export const SERVER_URL = withDatabase(process.env.DATABASE_URL || 'postgres://localhost/postgres', 'postgres');

export async function sql(url: string, query: string): Promise<string> {
  const { code, output } = await run('psql', [url, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query]);
  if (code !== 0) throw new Error(`psql failed: ${output}`);
  return output.trim();
}

export const dbName = (label: string) => `rmp_${label}_test_${randomBytes(4).toString('hex')}`;

export async function createDb(label: string) {
  const name = dbName(label);
  await sql(SERVER_URL, `create database ${name}`);
  return { name, url: withDatabase(SERVER_URL, name) };
}

/** Drops the database, then the four logins setup makes for it. Harmless when there are none. */
export async function dropDb(name: string) {
  await sql(SERVER_URL, `drop database if exists ${name} with (force)`);
  await sql(SERVER_URL, `drop role if exists ${PARTS.map((part) => `${name}_${part}`).join(', ')}`);
}

// ---------------------------------------------------------------- network
// Each Vitest worker has its own block of ports, below those the system hands out by itself (from 32768
// on Linux), so that two processes running side by side cannot be given the same one.
const FIRST_PORT = 20_000;
const PORTS_EACH = 1_000;
const BLOCKS = 12;
const block = FIRST_PORT + ((Number(process.env.VITEST_POOL_ID || 1) - 1) % BLOCKS) * PORTS_EACH;
// A random start, so that two separate runs on one computer are unlikely to meet.
let next = randomBytes(2).readUInt16BE() % PORTS_EACH;

const canListen = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });

export async function freePort(): Promise<number> {
  for (let tries = 0; tries < PORTS_EACH; tries += 1) {
    // Taken before the first await, so that two callers never look at the same port.
    const port = block + (next++ % PORTS_EACH);
    if ((await canListen(port, '0.0.0.0')) && (await canListen(port, '127.0.0.1'))) return port;
  }
  throw new Error(`No free port from ${block} to ${block + PORTS_EACH - 1}`);
}

// ---------------------------------------------------------------- repo copies
const SKIP = new Set(['.git', '.factory', '.next', 'node_modules', '.env']);

/** A copy of this checkout, placed inside a `.factory/` folder as the board's are. */
export function copyRepo() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'p001-')));
  const dir = join(base, '.factory', 'work', 'COPY');
  mkdirSync(dir, { recursive: true });
  cpSync(ROOT, dir, {
    recursive: true,
    filter: (source) => source === ROOT || !SKIP.has(relative(ROOT, source).split(sep)[0]!),
  });
  if (existsSync(join(ROOT, 'node_modules'))) symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  // The copy gets its own test, so that running its tests cannot start these ones again.
  rmSync(join(dir, 'tests', 'acceptance'), { recursive: true, force: true });
  rmSync(join(dir, 'tests', 'unit'), { recursive: true, force: true });
  put(dir, 'tests/unit/ok.test.ts', "import { expect, test } from 'vitest';\n\ntest('ok', () => {\n  expect(1).toBe(1);\n});\n");
  return { dir, remove: () => rmSync(base, { recursive: true, force: true }) };
}

export function put(root: string, path: string, body: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), body);
}
