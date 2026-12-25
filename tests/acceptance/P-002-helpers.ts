// Shared by the P-002 tests, and by the P-001 tests that need the per-part logins.
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import {
  BLANK, PARTS, SERVER_URL, cleanEnv, dbName, dropDb, run, sql, start, until, urlVariable, withDatabase,
  type Part, type Proc,
} from './P-001-helpers';

export interface Sandbox {
  dev: string;
  spare: string;
  dir: string;
  envFile: string;
  owner: string;
  setup: (extra?: Record<string, string>) => Promise<{ code: number | null; output: string }>;
  values: () => Record<string, string>;
  drop: () => Promise<void>;
}

/** Fresh database names and env file for scripts/setup.mjs. All four options are always passed. */
export function sandbox(label = 'dev', dev = dbName(label)): Sandbox {
  const spare = dbName('spare');
  const dir = mkdtempSync(join(tmpdir(), 'p002-'));
  const envFile = join(dir, 'env');
  // The `--` matters: without it Node takes the env-file option for itself.
  const args = ['--', 'scripts/setup.mjs', '--server', SERVER_URL, '--dev-db', dev, '--test-db', spare, '--env-file', envFile];
  return {
    dev,
    spare,
    dir,
    envFile,
    owner: withDatabase(SERVER_URL, dev),
    setup: (extra = {}) => run('node', args, cleanEnv(extra)),
    values: () => parseEnv(readFileSync(envFile, 'utf8')) as Record<string, string>,
    drop: async () => {
      await dropDb(dev);
      await dropDb(spare);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface Stack extends Sandbox {
  urls: Record<Part, string>;
  /** What the app and worker are given: the four URLs, and an empty DATABASE_URL. */
  env: Record<string, string>;
}

export function partUrls(values: Record<string, string>): Record<Part, string> {
  return Object.fromEntries(
    PARTS.map((part) => {
      const url = values[urlVariable(part)];
      if (!url) throw new Error(`setup did not write ${urlVariable(part)} to the env file`);
      return [part, url];
    }),
  ) as Record<Part, string>;
}

/** A newly set-up database, with the URLs setup wrote for it. */
export async function setupStack(label: string, box = sandbox(label)): Promise<Stack> {
  try {
    const result = await box.setup();
    if (result.code !== 0) throw new Error(`setup failed:\n${result.output}`);
    const urls = partUrls(box.values());
    const env = { ...BLANK, ...Object.fromEntries(PARTS.map((part) => [urlVariable(part), urls[part]])) };
    return { ...box, urls, env };
  } catch (error) {
    await box.drop();
    throw error;
  }
}

/** Runs each command in one session. With `stop` false, later commands run after a failure. */
export function psql(url: string, commands: string[], stop = true) {
  const args = [url, '-XAtq', '-v', `ON_ERROR_STOP=${stop ? 1 : 0}`, ...commands.flatMap((c) => ['-c', c])];
  return run('psql', args);
}

/** The owner connection, switched to another role by a connection option. */
export function switched(owner: string, role: string) {
  const url = new URL(owner);
  // Written by hand: psql does not read a "+" as a space.
  url.search = `${url.search ? `${url.search}&` : '?'}options=-c%20role%3D${role}`;
  return url.toString();
}

export const password = (url: string) => decodeURIComponent(new URL(url).password);

/** True when the URL's password is the one stored for its login. Holds even where the server trusts everyone. */
export async function passwordMatches(url: string): Promise<boolean> {
  const user = decodeURIComponent(new URL(url).username);
  if (!/^[a-z0-9_]+$/.test(user) || !password(url)) return false;
  const stored = await sql(SERVER_URL, `select rolpassword from pg_authid where rolname = '${user}'`);
  if (stored.startsWith('md5')) return stored === `md5${createHash('md5').update(password(url) + user).digest('hex')}`;
  const match = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):/.exec(stored);
  if (!match) return false;
  const salted = pbkdf2Sync(password(url), Buffer.from(match[2]!, 'base64'), Number(match[1]), 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  return createHash('sha256').update(clientKey).digest('base64') === match[3];
}

// ---------------------------------------------------------------- worker
// Started without npm or a shell in between, so signals and exit codes are the worker's own.
export const worker = (env: Record<string, string>) => start('node', ['--import', 'tsx', 'src/worker/index.ts'], cleanEnv(env));

// pg-boss keeps its own bookkeeping jobs under names starting with __pgboss.
export const heartbeats = async (owner: string) =>
  Number(await sql(owner, "select count(*) from pgboss.job where state = 'completed' and name not like '\\_\\_pgboss%'").catch(() => '0'));

export async function beat(owner: string, more: number, ms: number, procs: Proc[]) {
  await until('a completed heartbeat', ms, async () => {
    for (const proc of procs) {
      if (proc.child.exitCode !== null) throw new Error(`The worker exited:\n${proc.output()}`);
    }
    return (await heartbeats(owner)) > more;
  });
}
