// P-046 criteria 1, 2, 5 and 6: client and brief saves around a stalled database.
import { afterAll, beforeAll, describe, test, type ExpectStatic } from 'vitest';
import { sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { DOMAIN, addPerson } from './P-033-helpers';
import { DIRECTIONS, NOTHING, WHOLE, lane, rejectsStalled, settle, stored, submission, writeStraightAfter, type Lane } from './P-046-helpers';

let stack: Stack;

beforeAll(async () => {
  stack = await setupStack('stallsave');
}, 120_000);

afterAll(async () => {
  await stack?.drop();
}, 60_000);

const query = (q: string) => sql(stack.owner, q);

/** Criterion 5: nothing is left in a transaction, and a write outside one is stored. */
async function clean(expect: ExpectStatic, l: Lane) {
  expect.soft(await l.stuck(), 'criterion 5: sessions idle in transaction').toBe('0');
  const spare = await addPerson(stack.owner, 'viewer');
  await l.client.users.updateMany({ where: { id: spare.id }, data: { role: 'approver' } });
  expect.soft(await query(`select role from users where id = '${spare.id}'`), 'criterion 5: a plain write').toBe('approver');
}

const cases = (points: [string, string][]) =>
  points.flatMap(([at, pattern]) => DIRECTIONS.map((direction) => ({ at, pattern, direction })));

describe('criteria 1, 5 and 6: saveClient', () => {
  test.concurrent.for(
    cases([
      ['BEGIN', 'BEGIN'],
      ['set local', 'set local statement_timeout'],
      ['the client insert', 'insert into clients'],
      ['the brief insert', 'INSERT INTO "public"."client_briefs"'],
      ['the past posts insert', 'INSERT INTO "public"."client_assets"'],
      ['COMMIT', 'COMMIT'],
    ]),
  )(
    'criteria 1, 5 and 6: saveClient with the $direction stalled at $at',
    { timeout: 60_000 },
    async ({ pattern, direction }, { expect }) => {
      const l = await lane(stack, 'web');
      try {
        const by = (await addPerson(stack.owner, 'owner')).id;
        await l.save.saveClient(submission(), by);
        const first = submission();
        const second = submission();

        l.proxy.arm(pattern, direction);
        await rejectsStalled(expect, l, () => l.save.saveClient(first, by));
        const next = await l.save.saveClient(second, by).catch((e: Error) => e.message);
        await settle(l);

        expect.soft(next, 'criterion 1: the next save').toBe(true);
        expect.soft(await stored(stack.owner, second.id), 'criterion 1: the next save is stored').toBe(WHOLE);
        expect.soft([WHOLE, NOTHING], 'criterion 6: whole or not at all').toContain(await stored(stack.owner, first.id));
        await clean(expect, l);

        expect.soft(typeof (await l.save.saveClient(first, by)), 'criterion 6: sent again').toBe('boolean');
        expect.soft(await stored(stack.owner, first.id), 'criterion 6: exactly one after sending again').toBe(WHOLE);
      } finally {
        await l.close();
      }
    },
  );
});

describe('criteria 2, 5 and 6: saveBrief', () => {
  const versions = (id: string) =>
    query(`select string_agg(version::text, ',' order by version) from client_briefs where client_id = '${id}'`);
  const edited = { business: { website: 'https://new.example' }, budget: { currency: 'CAD' } };

  test.concurrent.for(
    cases([
      ['BEGIN', 'BEGIN'],
      ['set local', 'set local statement_timeout'],
      ['the client lock', 'for no key update'],
      ['reading the newest version', 'order by version desc limit 1'],
      ['the brief insert', 'INSERT INTO "public"."client_briefs"'],
      ['COMMIT', 'COMMIT'],
    ]),
  )(
    'criteria 2, 5 and 6: saveBrief with the $direction stalled at $at',
    { timeout: 60_000 },
    async ({ pattern, direction }, { expect }) => {
      const l = await lane(stack, 'web');
      try {
        const by = (await addPerson(stack.owner, 'owner')).id;
        const first = submission();
        const second = submission();
        await l.save.saveClient(first, by);
        await l.save.saveClient(second, by);

        l.proxy.arm(pattern, direction);
        await rejectsStalled(expect, l, () => l.save.saveBrief(first.id, 1, edited));
        const next = await l.save.saveBrief(second.id, 1, edited).catch((e: Error) => e.message);
        await settle(l);

        expect.soft(next, 'criterion 2: the next save').toEqual({ result: 'saved', version: 2 });
        expect.soft(await versions(second.id), 'criterion 2: the next save is stored').toBe('1,2');
        expect.soft(['1', '1,2'], 'criterion 6: whole or not at all').toContain(await versions(first.id));
        await clean(expect, l);

        const again = await l.save.saveBrief(first.id, 1, edited);
        expect.soft(['saved', 'unchanged'], 'criterion 6: sent again').toContain(again.result);
        expect.soft(await versions(first.id), 'criterion 6: exactly one new version').toBe('1,2');
      } finally {
        await l.close();
      }
    },
  );
});

describe('criterion 5: a plain write straight after a stalled save or sign-in', () => {
  type Stalled = [string, string, (l: Lane) => Promise<() => Promise<unknown>>];
  const stalls: Stalled[] = [
    ['saveClient', 'INSERT INTO "public"."client_assets"', async (l) => {
      const by = (await addPerson(stack.owner, 'owner')).id;
      await l.save.saveClient(submission(), by);
      return () => l.save.saveClient(submission(), by);
    }],
    ['saveBrief', 'INSERT INTO "public"."client_briefs"', async (l) => {
      const client = submission();
      await l.save.saveClient(client, (await addPerson(stack.owner, 'owner')).id);
      return () => l.save.saveBrief(client.id, 1, { budget: { currency: 'CAD' } });
    }],
    ['signIn', 'insert into sessions', async (l) => {
      const person = await addPerson(stack.owner, 'viewer');
      return () => l.session.signIn({ iss: 'https://id.example', ...person.account }, DOMAIN);
    }],
  ];

  test.concurrent.for(stalls.flatMap(([name, pattern, prepare]) => DIRECTIONS.map((direction) => ({ name, pattern, prepare, direction }))))(
    'criterion 5: a write after $name with the $direction stalled is stored',
    { timeout: 60_000 },
    async ({ pattern, prepare, direction }, { expect }) => {
      const l = await lane(stack, 'web');
      try {
        const spare = await addPerson(stack.owner, 'viewer');
        const stalled = await prepare(l);
        l.proxy.arm(pattern, direction);
        await rejectsStalled(expect, l, stalled);
        await writeStraightAfter(
          expect,
          l,
          () => l.client.users.updateMany({ where: { id: spare.id }, data: { role: 'approver' } }),
          async () => (await query(`select role from users where id = '${spare.id}'`)) === 'approver',
        );
      } finally {
        await l.close();
      }
    },
  );
});
