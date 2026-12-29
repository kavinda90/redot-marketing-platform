// Shared by the P-047 tests: a private Postgres server that checks passwords, with an owner like
// Render's default user (may create roles, not a superuser), and runners for the two new scripts.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { PARTS, ROOT, SERVER_URL, cleanEnv, freePort, run, sql, urlVariable, type Part } from './P-001-helpers';

export const passwordVariable = (part: Part) => `${part.toUpperCase()}_DB_PASSWORD`;
export type Passwords = Record<Part, string>;

/** 24 or more letters and digits, marked so that a leak is easy to see. */
export const secret = (label: string) => `Sentinel${label}${randomBytes(12).toString('hex')}`;
export const passwords = (): Passwords =>
  Object.fromEntries(PARTS.map((part) => [part, secret(part)])) as Passwords;
export const passwordEnv = (given: Passwords) =>
  Object.fromEntries(PARTS.map((part) => [passwordVariable(part), given[part]]));

/** A shell with none of the variables these scripts read, unless given. */
export function hostEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = cleanEnv();
  for (const key of Object.keys(env)) {
    if (/^(DB_HOST|DB_PORT|DB_NAME|\w+_DB_PASSWORD|APP_URL|AUTH_\w+|MARKETING_\w+|PG\w+|NODE_OPTIONS)$/.test(key)) delete env[key];
  }
  return { ...env, ...extra };
}

// ---------------------------------------------------------------- private server
/** The server's own version if installed, else any from 16 up: the migrations need 16. */
function serverBin(): string {
  const version = Number(execFileSync('psql', [SERVER_URL, '-XAtc', 'show server_version_num'], { encoding: 'utf8' }));
  const majors = [...new Set([Math.floor(version / 10_000), 16, 17, 18])];
  const found = [
    process.env.PG_BINDIR,
    ...majors.flatMap((major) => [
      `/usr/lib/postgresql/${major}/bin`,
      `/opt/homebrew/opt/postgresql@${major}/bin`,
      `/usr/local/opt/postgresql@${major}/bin`,
    ]),
    '/Applications/Postgres.app/Contents/Versions/latest/bin',
  ].find((dir) => dir && existsSync(join(dir, 'initdb')) && existsSync(join(dir, 'postgres')));
  if (!found) throw new Error('No Postgres server programs found. Set PG_BINDIR to the folder holding initdb.');
  return found;
}

export interface Cluster {
  port: number;
  /** A new empty database owned by the non-superuser owner. */
  database: (name?: string) => Promise<Database>;
  /** Superuser queries, for arranging and checking. */
  admin: (query: string, database?: string) => Promise<string>;
  url: (user: string, password: string, database: string) => string;
  ownerPassword: string;
  /** The superuser's URL, for scripts that are run as a superuser. */
  adminUrl: string;
  /** Everything the server has written to its log so far. */
  log: () => string;
  /** Changes a server setting, or with no value puts its default back. New sessions see it. */
  set: (setting: string, value?: string) => Promise<void>;
  stop: () => void;
}

export interface Database {
  name: string;
  ownerUrl: string;
  login: (part: Part, password: string) => string;
  query: (query: string) => Promise<string>;
}

export async function cluster(): Promise<Cluster> {
  const bin = serverBin();
  const dir = mkdtempSync(join(tmpdir(), 'p047pg-'));
  const data = join(dir, 'data');
  const superPassword = secret('super');
  const ownerPassword = secret('owner');
  writeFileSync(join(dir, 'pw'), superPassword);
  const env = { ...hostEnv(), LC_ALL: 'C' };
  const port = await freePort();
  execFileSync(join(bin, 'initdb'), ['-D', data, '-U', 'boss', '--auth=scram-sha-256', `--pwfile=${join(dir, 'pw')}`, '--locale=C', '-E', 'UTF8'], { env, stdio: 'pipe' });
  execFileSync(join(bin, 'pg_ctl'), ['-D', data, '-l', join(dir, 'log'), '-w', '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off`, 'start'], { env, stdio: 'ignore' });

  const url = (user: string, password: string, database: string) => `postgres://${user}:${password}@127.0.0.1:${port}/${database}`;
  const admin = (query: string, database = 'postgres') => sql(url('boss', superPassword, database), query);
  await admin(`create role rmp_staging_owner login createrole password '${ownerPassword}'`);

  return {
    port,
    url,
    admin,
    ownerPassword,
    adminUrl: url('boss', superPassword, 'postgres'),
    log: () => readFileSync(join(dir, 'log'), 'utf8'),
    async set(setting, value) {
      await admin(value === undefined ? `alter system reset ${setting}` : `alter system set ${setting} = '${value}'`);
      await admin('select pg_reload_conf()');
      // A reload takes a moment to reach new sessions.
      const wanted = value ?? (await admin(`select boot_val from pg_settings where name = '${setting}'`));
      for (let tries = 0; (await admin(`show ${setting}`)) !== wanted; tries += 1) {
        if (tries === 100) throw new Error(`${setting} did not become ${wanted}`);
        await new Promise((done) => setTimeout(done, 50));
      }
    },
    async database(name = `staging_${randomBytes(4).toString('hex')}`) {
      await admin(`create database "${name}" owner rmp_staging_owner`);
      return {
        name,
        ownerUrl: url('rmp_staging_owner', ownerPassword, name),
        login: (part, password) => url(`${name}_${part}`, password, name),
        query: (query) => admin(query, name),
      };
    },
    stop() {
      try {
        execFileSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], { env, stdio: 'ignore' });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

// ---------------------------------------------------------------- prepare
export async function prepare(env: Record<string, string>, root = ROOT) {
  const result = await run(process.execPath, ['scripts/prepare-database.mjs'], hostEnv(env), root, 60_000);
  // Criterion 7, on every run made by any test: no password and no database URL.
  expect(result.output).not.toMatch(/postgres(ql)?:\/\//i);
  for (const [name, value] of Object.entries(env)) {
    if (/PASSWORD/.test(name) && value.length >= 8) expect(result.output, `output shows ${name}`).not.toContain(value);
  }
  const owner = URL.parse(env.DATABASE_URL ?? '')?.password;
  if (owner) expect(result.output, 'output shows the owner password').not.toContain(owner);
  return result;
}

export const prepareEnv = (database: Database, given: Passwords) => ({
  DATABASE_URL: database.ownerUrl,
  ...passwordEnv(given),
});

export async function prepared(server: Cluster) {
  const database = await server.database();
  const given = passwords();
  const result = await prepare(prepareEnv(database, given));
  expect(result.code, result.output).toBe(0);
  return { database, given };
}

/** A refusal by the script itself, not by Node failing to find or load it. */
export function expectRefused(result: { code: number | null; output: string }) {
  expect(result.output).not.toMatch(/Cannot find module|MODULE_NOT_FOUND|SyntaxError/);
  expect(result.code, result.output).not.toBe(0);
  expect(result.code, 'it had to be killed').not.toBeNull();
}

export const connects = async (url: string) =>
  (await run('psql', [url, '-XAtqw', '-c', 'select 1'], hostEnv(), dirname(ROOT), 20_000)).code === 0;

export { urlVariable };
