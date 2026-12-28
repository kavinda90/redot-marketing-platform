// P-046: a database that goes quiet. Each lane is its own copy of the app's modules, with its own
// pools, talking to the database through its own proxy, so that cases can run side by side.
import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { vi, type ExpectStatic } from 'vitest';
import type { Part } from '../../src/db';
import { sleep, sql } from './P-001-helpers';
import type { Stack } from './P-002-helpers';

export type Direction = 'request' | 'reply';
export const DIRECTIONS: Direction[] = ['request', 'reply'];
export const STALL = 4_000;
/** The stall, the database's 5 s limit on an idle transaction, and a margin. */
const SETTLED = STALL + 5_000 + 800;

/** Passes bytes on in order; nothing leaves before `until`. */
function pipe(from: Socket, to: Socket, state: { until: number }, seen?: (chunk: Buffer) => void) {
  let last = Promise.resolve();
  from.on('data', (chunk) => {
    seen?.(chunk);
    last = last.then(async () => {
      const wait = state.until - Date.now();
      if (wait > 0) await sleep(wait);
      if (!to.destroyed) to.write(chunk);
    });
  });
  from.on('close', () => void last.then(() => to.end()));
  from.on('error', () => to.destroy());
}

async function startProxy(url: string) {
  const target = new URL(url);
  const sockets = new Set<Socket>();
  let armed: { pattern: string; direction: Direction; every: boolean } | undefined;
  const state = { held: 0, at: 0, opened: 0 };
  const server = createServer((client) => {
    const database = connect(Number(target.port || 5432), target.hostname);
    sockets.add(client).add(database);
    state.opened += 1;
    const up = { until: 0 };
    const down = { until: 0 };
    pipe(client, database, up, (chunk) => {
      if (!armed || !chunk.includes(armed.pattern)) return;
      (armed.direction === 'request' ? up : down).until = Date.now() + STALL;
      state.held += 1;
      state.at = Date.now();
      if (!armed.every) armed = undefined;
    });
    pipe(database, client, down);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const through = new URL(url);
  through.hostname = '127.0.0.1';
  through.port = String((server.address() as AddressInfo).port);
  return {
    url: through,
    state,
    /** Holds 4 s of one connection's traffic, from the next request that holds `pattern`. */
    arm(pattern: string, direction: Direction, every = false) {
      state.held = 0;
      armed = { pattern, direction, every };
    },
    disarm: () => (armed = undefined),
    close() {
      sockets.forEach((s) => s.destroy());
      server.close();
    },
  };
}

// The environment and the module registry are shared, so lanes are opened one at a time.
let opening: Promise<unknown> = Promise.resolve();

export function lane(stack: Stack, part: Part) {
  const next = opening.then(async () => {
    const proxy = await startProxy(stack.urls[part]);
    const name = `p046-${randomUUID().slice(0, 12)}`;
    proxy.url.searchParams.set('application_name', name);
    const variable = `${part.toUpperCase()}_DATABASE_URL`;
    process.env[variable] = proxy.url.toString();
    vi.resetModules();
    const shared = await import('../../src/db');
    const modules = {
      shared,
      save: await import('../../src/clients/save'),
      session: await import('../../src/auth/session'),
      run: await import('../../src/agents/run'),
      staff: await import('../../src/staff'),
      intake: await import('../../src/intake-queue'),
    };
    const client = await shared.db(part); // warms the pool
    const login = decodeURIComponent(new URL(stack.urls[part]).username);
    return {
      ...modules,
      client,
      proxy,
      /** Sessions of this lane left inside a transaction. */
      stuck: () =>
        sql(stack.owner, `select count(*) from pg_stat_activity
          where usename = '${login}' and application_name = '${name}' and state like 'idle in transaction%'`),
      async close() {
        proxy.close();
        await Promise.race([client.$disconnect().catch(() => {}), sleep(2_000)]);
      },
    };
  });
  opening = next.catch(() => {});
  return next;
}

export type Lane = Awaited<ReturnType<typeof lane>>;

/** The call must be refused within 10 s, with the traffic really held. */
export async function rejectsStalled(expect: ExpectStatic, l: Lane, call: () => Promise<unknown>) {
  const began = Date.now();
  const outcome = await call().then(
    () => 'resolved',
    () => 'rejected',
  );
  expect(l.proxy.state.held, 'the traffic was held').toBeGreaterThan(0);
  expect(outcome, 'the stalled call').toBe('rejected');
  expect(Date.now() - began).toBeLessThan(10_000);
}

/** Waits past the last stall and the database's idle limit. */
export const settle = (l: Lane) => sleep(Math.max(0, l.proxy.state.at + SETTLED - Date.now()));

export const submission = () => ({
  id: randomUUID(),
  name: `Client ${randomUUID().slice(0, 8)}`,
  timezone: 'America/Vancouver',
  currency: 'CAD',
  brief: { business: { website: 'https://bakery.example' }, budget: { currency: 'CAD' } },
  pastPosts: ['First post', 'Second post'],
});

/** Clients, briefs and past posts stored for this id, as the owner sees them. */
export const stored = (owner: string, id: string) =>
  sql(owner, `select concat_ws(' ', (select count(*) from clients where id = '${id}'),
    (select count(*) from client_briefs where client_id = '${id}'),
    (select count(*) from client_assets where client_id = '${id}'))`);
export const WHOLE = '1 1 2';
export const NOTHING = '0 0 0';

/**
 * The original loss: the first thing sent after the stall is a write outside any transaction. It may
 * be refused, but one that reports success must be stored, and nothing may be left open.
 */
export async function writeStraightAfter(expect: ExpectStatic, l: Lane, write: () => Promise<unknown>, isStored: () => Promise<boolean>) {
  const reported = await write().then(
    () => true,
    () => false,
  );
  await settle(l);
  if (reported) expect.soft(await isStored(), 'criterion 5: a write reported as done').toBe(true);
  expect.soft(await l.stuck(), 'criterion 5: sessions idle in transaction').toBe('0');
}
