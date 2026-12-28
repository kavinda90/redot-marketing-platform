// P-046 criteria 7 to 11: the intake queue, a full pool, connection reuse, the idle limit and
// staff changes on the shared client.
import { randomInt, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { open } from '../../src/db';
import { INTAKE_OPTIONS, INTAKE_QUEUE } from '../../src/intake-queue';
import { PARTS, sleep, sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { addPerson } from './P-033-helpers';
import { DIRECTIONS, WHOLE, lane, rejectsStalled, settle, stored, submission, type Lane } from './P-046-helpers';

let stack: Stack;

beforeAll(async () => {
  stack = await setupStack('stallpool');
  const boss = new PgBoss({ connectionString: stack.urls.queue, createSchema: false, supervise: false, schedule: false });
  await boss.start();
  await boss.createQueue(INTAKE_QUEUE, INTAKE_OPTIONS);
  await boss.stop();
}, 120_000);

afterAll(async () => {
  await stack?.drop();
}, 60_000);

const query = (q: string) => sql(stack.owner, q);

describe('criterion 7: requestIntake', () => {
  const waiting = async (id: string) =>
    Number(await query(`select count(*) from pgboss.job where name = '${INTAKE_QUEUE}' and data ->> 'clientId' = '${id}' and state = 'created'`));

  test.concurrent.for(DIRECTIONS)(
    'criterion 7: the %s stalled while adding a job loses no later job and doubles none',
    { timeout: 60_000 },
    async (direction, { expect }) => {
      const l = await lane(stack, 'queue');
      try {
        const [first, second] = [randomUUID(), randomUUID()];
        await l.intake.requestIntake(randomUUID()); // warms the queue's pool

        l.proxy.arm('INSERT INTO pgboss.', direction);
        await rejectsStalled(expect, l, () => l.intake.requestIntake(first));
        const next = await l.intake.requestIntake(second).then(
          () => true,
          () => false,
        );
        await settle(l);

        if (next) expect.soft(await waiting(second), 'a request that resolved').toBe(1);
        expect.soft(await l.stuck()).toBe('0');
        await l.intake.requestIntake(first);
        await l.intake.requestIntake(first);
        expect.soft(await waiting(first), 'after repeating the stalled request').toBe(1);
      } finally {
        await l.close();
      }
    },
  );
});

describe('criterion 8: ten stalled transactions', () => {
  test.each(DIRECTIONS)(
    'criterion 8: ten saves with the %s stalled do not use up the pool',
    async (direction) => {
      const l = await lane(stack, 'web');
      try {
        const by = (await addPerson(stack.owner, 'owner')).id;
        await l.save.saveClient(submission(), by);

        l.proxy.arm('INSERT INTO "public"."client_briefs"', direction, true);
        const outcomes = await Promise.allSettled(Array.from({ length: 10 }, () => l.save.saveClient(submission(), by)));
        l.proxy.disarm();
        expect(l.proxy.state.held, 'connections held').toBe(10);
        expect(outcomes.map((o) => o.status)).toEqual(Array(10).fill('rejected'));

        const after = submission();
        const saved = await l.save.saveClient(after, by).catch((e: Error) => e.message);
        await settle(l);
        expect.soft(saved, 'a save after the stall').toBe(true);
        expect.soft(await stored(stack.owner, after.id)).toBe(WHOLE);
        expect.soft(await l.stuck()).toBe('0');
      } finally {
        await l.close();
      }
    },
    60_000,
  );
});

describe('criterion 9: a healthy connection is kept', () => {
  test('criterion 9: commits and ordinary database errors keep the same connection', async () => {
    const l = await lane(stack, 'web');
    try {
      const pid = (tx: Pick<Lane['client'], '$queryRaw'>) =>
        tx.$queryRaw<{ pid: number }[]>`select pg_backend_pid() as pid`.then((rows) => rows[0]!.pid);
      const inside = () => l.client.$transaction((tx) => pid(tx));
      const first = await inside();

      expect(await inside(), 'after a commit').toBe(first);
      await expect(l.client.$transaction((tx) => tx.$queryRaw`select 1 / 0`)).rejects.toThrow();
      expect(await inside(), 'after a database error').toBe(first);
      await expect(
        l.client.$transaction(async (tx) => {
          await tx.$executeRaw`insert into sessions (token_hash, user_id, expires_at) values ('x', ${randomUUID()}::uuid, now())`;
        }),
      ).rejects.toThrow();
      expect(await inside(), 'after a broken constraint').toBe(first);
      await expect(
        l.client.$transaction(async () => {
          throw new Error('the caller gave up');
        }),
      ).rejects.toThrow('the caller gave up');
      expect(await inside(), 'after the caller threw').toBe(first);
      expect(await pid(l.client), 'outside a transaction').toBe(first);
      expect(l.proxy.state.opened, 'connections opened').toBe(1);
    } finally {
      await l.close();
    }
  }, 30_000);
});

describe('criterion 10: an idle transaction', () => {
  test.concurrent.for(PARTS)(
    'criterion 10: on the %s client it is ended after 5 s and its locks are freed',
    { timeout: 30_000 },
    async (part, { expect }) => {
      process.env[`${part.toUpperCase()}_DATABASE_URL`] = stack.urls[part];
      const client = await open(part);
      const key = randomInt(1, 2 ** 31);
      const free = () => query(`select pg_try_advisory_xact_lock(${key})`);
      try {
        const held = client.$transaction(
          async (tx) => {
            await tx.$executeRaw`select pg_advisory_xact_lock(${key}::bigint)`;
            await sleep(8_000);
            await tx.$executeRaw`select 1`;
          },
          { timeout: 30_000 },
        );
        const ended = held.then(
          () => false,
          () => true,
        );
        await sleep(2_000);
        expect(await free(), 'held while the transaction is young').toBe('f');
        await sleep(4_500);
        expect.soft(await free(), 'freed after 5 s idle').toBe('t');
        expect.soft(await ended, 'the transaction failed').toBe(true);
      } finally {
        await client.$disconnect();
      }
    },
  );
});

describe('criterion 11: staff changes on the shared client', () => {
  test('criterion 11: a change uses the shared connection and leaves no actor or time limit on it', async () => {
    const l = await lane(stack, 'web');
    try {
      const boss = await addPerson(stack.owner, 'owner');
      const person = await addPerson(stack.owner, 'viewer');
      const settings = () =>
        l.client.$queryRaw<{ actor: string; statement: string }[]>`
          select coalesce(current_setting('rmp.actor', true), '') as actor, current_setting('statement_timeout') as statement`;
      const before = await settings();

      expect(await l.staff.changeStaff(boss.id, { action: 'role', id: person.id, role: 'approver' })).toBe('saved');
      expect(await l.staff.changeStaff(boss.id, { action: 'role', id: person.id, role: 'viewer' })).toBe('saved');
      expect(l.proxy.state.opened, 'connections opened').toBe(1);
      expect(await settings()).toEqual(before);
    } finally {
      await l.close();
    }
  }, 30_000);
});
