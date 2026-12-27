// P-024: `npm start` and `npm run dev` answer on this computer only.
import { cpSync, rmSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, type TestContext } from 'vitest';
import { BLANK, ROOT, cleanEnv, copyRepo, freePort, kill, start, until, type Proc } from './P-001-helpers';
import { buildApp, health } from './health-page';

const own = Object.values(networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .filter((entry) => !entry.internal)
  .map((entry) => entry.address);
// IPv6 link-local addresses need a zone to connect to.
const reachable = own.filter((address) => !/^fe80:/i.test(address));

const NO_ADDRESS = 'NOT SHOWN: this computer has no network address, so there is nothing to connect to or to print';

function needsAddress(context: TestContext) {
  if (reachable.length > 0) return;
  console.warn(`P-024, ${context.task.name}: ${NO_ADDRESS}`);
  context.skip(NO_ADDRESS);
}

/** Refused and timed out both count as not accepted. */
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

async function expectNotAccepted(context: TestContext, port: number) {
  needsAddress(context);
  const accepted = await Promise.all(reachable.map(async (address) => ((await accepts(port, address)) ? address : null)));
  expect(accepted.filter(Boolean), `port ${port} accepted a connection on these network addresses`).toEqual([]);
}

interface Served {
  proc: Proc;
  port: number;
}

/** Starts a server and waits for /health on 127.0.0.1, so that "not accepted" cannot mean "not started yet". */
async function serve(mode: 'start' | 'dev', cwd: string, extra: Record<string, string> = {}): Promise<Served> {
  const port = await freePort();
  const env = cleanEnv({ ...BLANK, ...extra, ...(mode === 'start' ? { PORT: String(port) } : {}) });
  const args = mode === 'start' ? ['start'] : ['run', 'dev', '--', '-p', String(port)];
  const proc = start('npm', args, env, cwd);
  try {
    await until(`npm ${args.join(' ')} to answer /health on 127.0.0.1:${port}`, 90_000, async () => {
      if (proc.child.exitCode !== null) throw new Error(`npm ${args.join(' ')} exited:\n${proc.output()}`);
      return (await health(port).catch(() => null))?.status === 200 && proc.output().includes('Ready in');
    });
  } catch (error) {
    await kill(proc);
    throw new Error(`${String(error)}\n${proc.output().slice(-3_000)}`);
  }
  return { proc, port };
}

function expectNoAddressPrinted(context: TestContext, output: string) {
  needsAddress(context);
  const shown = output.toLowerCase();
  expect(own.filter((address) => shown.includes(address.toLowerCase().split('%')[0]!)), output).toEqual([]);
}

// Without this, an address that nothing can connect to would make the checks below pass for the wrong reason.
test('criteria 2 and 3 (control): a server listening on a network address is seen as accepting', async (context) => {
  needsAddress(context);
  for (const address of reachable) {
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, address, resolve));
    try {
      expect(await accepts((server.address() as AddressInfo).port, address), address).toBe(true);
    } finally {
      server.close();
    }
  }
}, 60_000);

describe('npm start', () => {
  beforeAll(buildApp, 420_000);

  describe('as documented', () => {
    let served: Served | undefined;

    beforeAll(async () => {
      served = await serve('start', ROOT);
    }, 120_000);

    afterAll(async () => {
      if (served) await kill(served.proc);
    });

    test('criterion 1: after npm run build, npm start answers /health on 127.0.0.1 with status 200', async () => {
      expect((await health(served!.port)).status).toBe(200);
    }, 30_000);

    test('criterion 2: npm start does not accept a connection on any network address', async (context) => {
      await expectNotAccepted(context, served!.port);
    }, 30_000);

    test('criterion 5: PORT=<port> npm start listens on that port', async () => {
      expect(await accepts(served!.port, '127.0.0.1'), served!.proc.output()).toBe(true);
    }, 30_000);

    test('criterion 6: the startup output of npm start shows no network address', (context) => {
      expectNoAddressPrinted(context, served!.proc.output());
    });
  });

  test('criterion 4: with HOSTNAME=0.0.0.0, npm start still answers locally and on no network address', async (context) => {
    const served = await serve('start', ROOT, { HOSTNAME: '0.0.0.0' });
    try {
      await expectNotAccepted(context, served.port);
    } finally {
      await kill(served.proc);
    }
  }, 120_000);
});

describe('npm run dev', () => {
  // A copy, so that the dev server cannot write into this checkout.
  let copy: ReturnType<typeof copyRepo> | undefined;

  beforeAll(() => {
    copy = copyRepo();
    // copyRepo links node_modules, and Turbopack cannot resolve Next through a link that leaves the copy,
    // so /health would fail. Removing the link leaves the real folder alone.
    const modules = join(copy.dir, 'node_modules');
    rmSync(modules);
    cpSync(join(ROOT, 'node_modules'), modules, { recursive: true, verbatimSymlinks: true });
  }, 240_000);

  afterAll(() => copy?.remove());

  describe('as documented', () => {
    let served: Served | undefined;

    beforeAll(async () => {
      served = await serve('dev', copy!.dir);
    }, 120_000);

    afterAll(async () => {
      if (served) await kill(served.proc);
    });

    test('criterion 3: npm run dev answers /health on 127.0.0.1 with status 200', async () => {
      expect((await health(served!.port)).status).toBe(200);
    }, 30_000);

    test('criterion 3: npm run dev does not accept a connection on any network address', async (context) => {
      await expectNotAccepted(context, served!.port);
    }, 30_000);

    test('criterion 5: npm run dev -- -p <port> listens on that port', async () => {
      expect(await accepts(served!.port, '127.0.0.1'), served!.proc.output()).toBe(true);
    }, 30_000);

    test('criterion 6: the startup output of npm run dev shows no network address', (context) => {
      expectNoAddressPrinted(context, served!.proc.output());
    });
  });

  test('criterion 4: with HOSTNAME=0.0.0.0, npm run dev still answers locally and on no network address', async (context) => {
    const served = await serve('dev', copy!.dir, { HOSTNAME: '0.0.0.0' });
    try {
      await expectNotAccepted(context, served.port);
    } finally {
      await kill(served.proc);
    }
  }, 120_000);
});
