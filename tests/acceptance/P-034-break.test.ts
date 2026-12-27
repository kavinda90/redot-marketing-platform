// P-034, after the build: a database that goes quiet partway through a change, and two writes under
// repeatable read. The app's web pool talks to the database through a proxy that can hold traffic back.
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { db } from '../../src/db';
import { changeStaff } from '../../src/staff';
import { sleep, sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { addPerson } from './P-033-helpers';

type Direction = 'request' | 'reply';
let stack: Stack;
let proxy: Server;
let armed: { pattern: string; direction: Direction; ms: number } | undefined;
const sockets = new Set<Socket>();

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

beforeAll(async () => {
  stack = await setupStack('staffbreak');
  const target = new URL(stack.urls.web);
  proxy = createServer((client) => {
    const server = connect(Number(target.port || 5432), target.hostname);
    sockets.add(client).add(server);
    const up = { until: 0 };
    const down = { until: 0 };
    pipe(client, server, up, (chunk) => {
      if (!armed || !chunk.includes(armed.pattern)) return;
      (armed.direction === 'request' ? up : down).until = Date.now() + armed.ms;
      armed = undefined;
    });
    pipe(server, client, down);
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  const through = new URL(stack.urls.web);
  through.hostname = '127.0.0.1';
  through.port = String((proxy.address() as AddressInfo).port);
  process.env.WEB_DATABASE_URL = through.toString();
}, 120_000);

afterAll(async () => {
  await (await db('web').catch(() => undefined))?.$disconnect();
  sockets.forEach((s) => s.destroy());
  proxy?.close();
  await stack?.drop();
}, 60_000);

const query = (q: string) => sql(stack.owner, q);
const lastBy = (id: string) => query(`select coalesce(detail ->> 'by', 'null') from audit_log where subject = '${id}' order by id desc limit 1`);

describe('criteria 9 and 14: the database goes quiet partway through a change', () => {
  const points: [string, string][] = [
    ['naming the actor', 'set_config'],
    ['the write', 'UPDATE "public"."users"'],
    ['the commit', 'COMMIT'],
  ];
  const cases = points.flatMap(([at, pattern]) =>
    (['request', 'reply'] as const).flatMap((direction) => [2_500, 4_000].map((ms) => ({ at, pattern, direction, ms }))),
  );

  test.each(cases)(
    'criteria 9 and 14: a $direction held $ms ms at $at leaves nothing behind for the next change',
    async ({ pattern, direction, ms }) => {
      const boss = await addPerson(stack.owner, 'owner');
      const first = await addPerson(stack.owner, 'viewer');
      const second = await addPerson(stack.owner, 'viewer');
      const third = await addPerson(stack.owner, 'viewer');
      await changeStaff(boss.id, { action: 'role', id: first.id, role: 'viewer' }); // warms the pool

      armed = { pattern, direction, ms };
      const began = Date.now();
      await expect(changeStaff(boss.id, { action: 'role', id: first.id, role: 'approver' })).rejects.toThrow();
      expect(armed, 'the traffic was held').toBeUndefined();
      expect(Date.now() - began).toBeLessThan(10_000);

      // Straight away, as the next person's request would: one write with no actor, one by an owner.
      const client = await db('web');
      const plain = await client.users.updateMany({ where: { id: second.id }, data: { role: 'approver' } }).then(
        () => true,
        () => false,
      );
      const owned = await changeStaff(boss.id, { action: 'role', id: third.id, role: 'approver' }).catch(() => 'threw');
      await sleep(ms + 5_500); // past the database's limit on an idle transaction

      // Whatever said it was saved is saved, and the write without an actor never names one.
      if (plain) {
        expect(await query(`select role from users where id = '${second.id}'`), 'a write reported as done').toBe('approver');
        expect(await lastBy(second.id), 'by on a write with no actor').toBe('null');
      }
      if (owned === 'saved') {
        expect(await query(`select role from users where id = '${third.id}'`), 'a change reported as saved').toBe('approver');
        expect(await lastBy(third.id)).toBe(boss.id);
      }
    },
    40_000,
  );
});

describe('criterion 14: after a 503', () => {
  test('criteria 9 and 14: a later write reported as done is not lost with the stuck transaction', async () => {
    const boss = await addPerson(stack.owner, 'owner');
    const first = await addPerson(stack.owner, 'viewer');
    const second = await addPerson(stack.owner, 'viewer');
    await changeStaff(boss.id, { action: 'role', id: first.id, role: 'viewer' });

    armed = { pattern: 'UPDATE "public"."users"', direction: 'reply', ms: 4_000 };
    await expect(changeStaff(boss.id, { action: 'role', id: first.id, role: 'approver' })).rejects.toThrow();
    const client = await db('web');
    const done = await client.users.updateMany({ where: { id: second.id }, data: { role: 'approver' } }).then(
      () => true,
      () => false,
    );
    await sleep(9_500);
    if (done) expect(await query(`select role from users where id = '${second.id}'`)).toBe('approver');
  }, 40_000);
});

describe('criterion 10: two direct SQL writes under repeatable read', () => {
  test('criterion 10: two owners stepping down at once leave one active owner', async () => {
    const a = await addPerson(stack.owner, 'owner');
    const b = await addPerson(stack.owner, 'owner');
    await query(`update users set role = 'viewer' where role = 'owner' and active and id not in ('${a.id}', '${b.id}')`);
    const down = (id: string, hold: number) =>
      query(`begin isolation level repeatable read; select count(*) from users; select pg_sleep(${hold});
        update users set role = 'viewer' where id = '${id}'; select pg_sleep(${hold}); commit`).catch((e: Error) => e.message);
    await Promise.all([down(a.id, 1), down(b.id, 1)]);
    expect(await query(`select count(*) from users where role = 'owner' and active`)).toBe('1');
  }, 30_000);
});
