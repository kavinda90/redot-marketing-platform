// P-047 criteria 8 to 12 and 15: scripts/hosted.mjs, and setup still working.
import { rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { PARTS, ROOT, freePort, kill, killAll, run, start, until, type Part, type Proc } from './P-001-helpers';
import { setupStack } from './P-002-helpers';
import { buildApp, health } from './health-page';
import {
  cluster, expectRefused, hostEnv, passwordVariable, prepared, secret, urlVariable,
  type Cluster, type Database, type Passwords,
} from './P-047-helpers';

let server: Cluster;
let database: Database;
let given: Passwords;

beforeAll(async () => {
  server = await cluster();
}, 120_000);
beforeAll(buildApp, 420_000);
beforeAll(async () => {
  ({ database, given } = await prepared(server));
}, 120_000);
afterEach(async () => {
  await killAll();
});
afterAll(() => server?.stop());

const NEEDS: Record<'web' | 'worker' | 'staff', Part[]> = {
  web: ['web', 'queue'],
  worker: ['queue', 'agent', 'executor'],
  staff: ['web'],
};
type Command = keyof typeof NEEDS;

/** What Render gives each service: where the database is, and that service's own passwords. */
function variables(command: Command): Record<string, string> {
  return {
    DB_HOST: '127.0.0.1',
    DB_PORT: String(server.port),
    DB_NAME: database.name,
    ...Object.fromEntries(NEEDS[command].map((part) => [passwordVariable(part), given[part]])),
    ...(command === 'worker' ? { MARKETING_ANTHROPIC_API_KEY: 'test-key-never-used' } : {}),
  };
}

const hosted = (args: string[], env: Record<string, string>) => start('node', ['scripts/hosted.mjs', ...args], hostEnv(env));
const runHosted = (args: string[], env: Record<string, string>) =>
  run('node', ['scripts/hosted.mjs', ...args], hostEnv(env), ROOT, 30_000);

const accepts = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ port, host });
    const done = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(2_000, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });

async function web(env = variables('web')) {
  const port = await freePort();
  const proc = hosted(['web'], { ...env, PORT: String(port) });
  await until('hosted web to answer /health', 60_000, async () => {
    if (proc.child.exitCode !== null) throw new Error(`hosted web exited:\n${proc.output()}`);
    return (await health(port).catch(() => null))?.status === 200;
  });
  return { proc, port };
}

async function working(proc: Proc, port: number) {
  await until('/health to show three ok', 45_000, async () => {
    if (proc.child.exitCode !== null) throw new Error(`hosted worker exited:\n${proc.output()}`);
    const { rows } = await health(port);
    return rows.app === 'ok' && rows.database === 'ok' && rows.worker === 'ok';
  });
}

const forgetHeartbeats = () => database.query('delete from pgboss.job').catch(() => '');

test('criterion 8: hosted web answers /health with 200 at PORT, on the network and not only this computer', async (context) => {
  const { port } = await web();
  expect((await health(port)).status).toBe(200);
  const outside = Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal && entry.family === 'IPv4');
  if (!outside.length) context.skip('NOT SHOWN: this computer has no network address');
  expect(await accepts(port, outside[0]!.address), 'not listening on 0.0.0.0').toBe(true);
}, 90_000);

test('criterion 9: hosted web and hosted worker run from DB_HOST, DB_PORT, DB_NAME and their own passwords', async () => {
  await forgetHeartbeats();
  const app = await web();
  const worker = hosted(['worker'], variables('worker'));
  await working(worker, app.port);
  const output = app.proc.output() + worker.output();
  for (const password of Object.values(given)) expect(output).not.toContain(password);
}, 150_000);

test('criterion 9: a full <PART>_DATABASE_URL is used instead when set', async () => {
  await forgetHeartbeats();
  // DB_* point nowhere and no password is given, so only the full URLs can work.
  const env = async (command: Command) => ({
    DB_HOST: '127.0.0.1',
    DB_PORT: String(await freePort()),
    DB_NAME: 'no_such_database',
    ...Object.fromEntries(NEEDS[command].map((part) => [urlVariable(part), database.login(part, given[part])])),
    ...(command === 'worker' ? { MARKETING_ANTHROPIC_API_KEY: 'test-key-never-used' } : {}),
  });
  const app = await web(await env('web'));
  await working(hosted(['worker'], await env('worker')), app.port);
}, 150_000);

test('criterion 10: hosted staff add makes the first owner, and arguments and exit code pass through', async () => {
  const args = ['staff', 'add', '--email', 'first@redot.global', '--name', 'First Owner', '--role', 'owner'];
  const added = await runHosted(args, variables('staff'));
  expect(added.code, added.output).toBe(0);
  expect(await database.query("select name, role, active from users where email = 'first@redot.global'")).toBe('First Owner|owner|t');

  const again = await runHosted(args, variables('staff'));
  expect(again.code, again.output).toBe(1);
  expect(again.output).toContain('already been added');
  const badRole = await runHosted(['staff', 'add', '--email', 'b@redot.global', '--name', 'B', '--role', 'king'], variables('staff'));
  expect(badRole.code, badRole.output).toBe(1);
  expect(badRole.output).toContain('--role must be one of');
}, 90_000);

/** Every value given, so that any of them in the output is caught. */
function marked(command: Command): Record<string, string> {
  return {
    DB_HOST: 'sentinel-host.invalid',
    DB_PORT: '6543',
    DB_NAME: 'sentinel_name',
    PORT: '3999',
    ...Object.fromEntries(NEEDS[command].map((part) => [passwordVariable(part), secret(part)])),
  };
}

function expectQuietRefusal(result: { code: number | null; output: string }, env: Record<string, string>) {
  expectRefused(result);
  for (const [name, value] of Object.entries(env)) {
    if (value && name !== 'PORT') expect(result.output, name).not.toContain(value);
  }
}

test.each(['web', 'worker', 'staff'] as const)('criterion 11: hosted %s refuses when DATABASE_URL is set', async (command) => {
  const env = { ...marked(command), DATABASE_URL: `postgres://owner:${secret('owner')}@sentinel-owner.invalid/db` };
  const result = await runHosted([command], env);
  expectQuietRefusal(result, env);
  expect(result.output).not.toContain('sentinel-owner');
}, 60_000);

const MISSING = (['web', 'worker', 'staff'] as const).flatMap((command) =>
  ['DB_HOST', 'DB_PORT', 'DB_NAME', ...NEEDS[command].map(passwordVariable)].map((name) => [command, name] as const),
);

test.each(MISSING)('criterion 11: hosted %s refuses when %s is missing', async (command, name) => {
  const env = marked(command);
  delete env[name];
  expectQuietRefusal(await runHosted([command], env), env);
}, 60_000);

test.each([[['deploy']], [[]], [['web; echo']]])('criterion 11: hosted refuses the unknown command %j', async (args) => {
  const env = { ...marked('web'), ...marked('worker') };
  expectQuietRefusal(await runHosted(args, env), env);
}, 60_000);

/** Signals hosted alone, as a host does, then looks for anything left in its process group. */
async function stopsCleanly(proc: Proc) {
  const pid = proc.child.pid!;
  const began = Date.now();
  process.kill(pid, 'SIGTERM');
  await until('hosted to exit', 10_000, () => proc.child.exitCode !== null || proc.child.signalCode !== null);
  await until('its children to exit', Math.max(500, 10_000 - (Date.now() - began)), () => {
    try {
      process.kill(-pid, 0);
      return false;
    } catch {
      return true;
    }
  });
}

test('criterion 12: SIGTERM stops hosted web and leaves no process behind', async () => {
  const { proc, port } = await web();
  try {
    await stopsCleanly(proc);
    expect(await accepts(port, '127.0.0.1')).toBe(false);
  } finally {
    await kill(proc);
  }
}, 90_000);

test('criterion 12: SIGTERM stops hosted worker and leaves no process behind', async () => {
  const proc = hosted(['worker'], variables('worker'));
  try {
    await until('the worker to start', 45_000, () => proc.output().includes('Worker started.'));
    await stopsCleanly(proc);
  } finally {
    await kill(proc);
  }
}, 90_000);

test.each(['web', 'worker'] as const)('criterion 12: when the %s process exits by itself, hosted exits with its code', async (command) => {
  const dir = mkdtempSync(join(tmpdir(), 'p047-exit-'));
  try {
    // Makes every Node process except hosted itself exit with 7 shortly after it starts.
    const preload = join(dir, 'exit.cjs');
    writeFileSync(preload, "if (!String(process.argv[1]).endsWith('hosted.mjs')) setTimeout(() => process.exit(7), 1500);\n");
    const result = await runHosted([command], { ...variables(command), PORT: String(await freePort()), NODE_OPTIONS: `--require ${preload}` });
    expect(result.code, result.output).toBe(7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

// The rest of criterion 15 is the existing setup tests themselves, which stay as they are.
test('criterion 15: npm run setup still writes the four logins after its login code is shared', async () => {
  const stack = await setupStack('p047');
  try {
    for (const part of PARTS) expect(new URL(stack.urls[part]).username).toBe(`${stack.dev}_${part}`);
  } finally {
    await stack.drop();
  }
}, 120_000);
