// P-034 criteria 7 and 9-11, 13 and 15: the rules the database keeps, the staff command and the migration.
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ROOT, cleanEnv, createDb, dropDb, run, sleep, sql } from './P-001-helpers';
import { psql, setupStack, type Stack } from './P-002-helpers';
import { addPerson } from './P-033-helpers';

let stack: Stack;

beforeAll(async () => {
  stack = await setupStack('staffdb');
}, 120_000);
afterAll(async () => {
  await stack?.drop();
});

const LAST = /there must be at least one active owner/;
const NOT_OWNER = /only an active owner can change staff/;

const staff = (...args: string[]) => run('npm', ['run', 'staff', '--', ...args], cleanEnv(stack.env));
const owner = (options: { active?: boolean } = {}) => addPerson(stack.owner, 'owner', options);
const state = (url = stack.owner) =>
  sql(url, `select (select coalesce(jsonb_agg(u order by id), '[]') from users u), (select count(*) from audit_log)`);
const activeOwners = async (url = stack.owner) =>
  Number(await sql(url, `select count(*) from users where role = 'owner' and active`));
const lastAudit = async (id: string, url = stack.owner) =>
  JSON.parse(await sql(url, `select detail from audit_log where subject = '${id}' order by id desc limit 1`)) as Record<string, unknown>;
const auditCount = async (id: string) => Number(await sql(stack.owner, `select count(*) from audit_log where subject = '${id}'`));
const asActor = (actor: string, query: string) => `begin; select set_config('rmp.actor', '${actor}', true); ${query}; commit`;

/** Leaves exactly `count` active owners, all new. */
async function owners(count: number) {
  const made = [];
  for (let i = 0; i < count; i += 1) made.push(await owner());
  await sql(stack.owner, `update users set role = 'viewer' where role = 'owner' and active and id not in (${made.map((p) => `'${p.id}'`).join(', ')})`);
  expect(await activeOwners()).toBe(count);
  return made;
}

describe('criterion 10: the last active owner', () => {
  test.each([
    ['deactivating', 'active = false'],
    ['lowering to approver', "role = 'approver'"],
    ['lowering to viewer', "role = 'viewer'"],
  ])('criterion 10: %s the last active owner by direct SQL is refused and changes nothing', async (_what, set) => {
    const [only] = await owners(1);
    await owner({ active: false }); // an inactive owner does not count
    for (const url of [stack.owner, stack.urls.web]) {
      const before = await state();
      await expect(sql(url, `update users set ${set} where id = '${only!.id}'`)).rejects.toThrow(LAST);
      expect(await state()).toBe(before);
    }
  }, 60_000);

  test('criterion 10: one statement that removes every owner changes nothing', async () => {
    await owners(3);
    const before = await state();
    await expect(sql(stack.owner, `update users set active = false where role = 'owner'`)).rejects.toThrow(LAST);
    expect(await state()).toBe(before);
  }, 60_000);

  test('criterion 10: renaming the last owner, and changing inactive owners, still work', async () => {
    const [only] = await owners(1);
    const gone = await owner({ active: false });
    await sql(stack.owner, `update users set name = 'Renamed', role = 'owner', active = true where id = '${only!.id}'`);
    await sql(stack.owner, `update users set role = 'viewer' where id = '${gone.id}'`);
    expect(await activeOwners()).toBe(1);
  }, 60_000);

  test.each([
    ['deactivate', []],
    ['role', ['--role', 'viewer']],
  ])('criterion 10: the command `%s` on the last owner prints a plain message, exits non-zero and changes nothing', async (command, extra) => {
    const [only] = await owners(1);
    const before = await state();
    const result = await staff(command, '--email', only!.email, ...extra);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toMatch(/(at least one|last)[^\n]*owner/i);
    expect(result.output).not.toMatch(/prisma|invocation|P0001|ConnectorError|\n\s+at /i);
    expect(await state()).toBe(before);
  }, 60_000);
});

describe('criterion 11: two owners at the same moment', () => {
  /** The first transaction stays open while the second tries its change. */
  async function race(first: string, second: string) {
    const one = sql(stack.owner, first.replace(/; commit$/, '; select pg_sleep(1.5); commit')).then(() => 'done', (e: Error) => e.message);
    await sleeping();
    const two = sql(stack.owner, second).then(() => 'done', (e: Error) => e.message);
    return Promise.all([one, two]);
  }

  test('criterion 11: two owners removing each other leave one active owner', async () => {
    const [a, b] = await owners(2);
    const off = (actor: string, target: string) => asActor(actor, `update users set active = false where id = '${target}'`);
    const [one, two] = await race(off(a!.id, b!.id), off(b!.id, a!.id));
    expect(one).toBe('done');
    expect(two).toMatch(new RegExp(`${NOT_OWNER.source}|${LAST.source}`));
    expect(await activeOwners()).toBe(1);
  }, 60_000);

  test.each([
    ['with an actor', (id: string, q: string) => asActor(id, q)],
    ['by direct SQL', (_id: string, q: string) => `begin; ${q}; commit`],
  ])('criterion 11: two owners both stepping down %s leave one active owner', async (_how, wrap) => {
    const [a, b] = await owners(2);
    const down = (id: string) => wrap(id, `update users set role = 'viewer' where id = '${id}'`);
    const [one, two] = await race(down(a!.id), down(b!.id));
    expect(one).toBe('done');
    expect(two).toMatch(LAST);
    expect(await activeOwners()).toBe(1);
  }, 60_000);
});

/** Waits until a session on this database is inside pg_sleep, so its earlier statements hold their locks. */
async function sleeping() {
  for (let i = 0; i < 100; i += 1) {
    const found = await sql(stack.owner, `select count(*) from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep'`);
    if (found !== '0') return;
    await sleep(50);
  }
  throw new Error('the first transaction never started to wait');
}

describe('criterion 13: the actor at the moment of the write', () => {
  test.each(['inactive owner', 'approver', 'viewer', 'unknown'])('criterion 13: a write by an %s actor is refused', async (kind) => {
    await owners(1);
    const actor =
      kind === 'unknown' ? '00000000-0000-4000-8000-000000000000'
      : kind === 'inactive owner' ? (await owner({ active: false })).id
      : (await addPerson(stack.owner, kind)).id;
    const target = await addPerson(stack.owner, 'viewer');
    const before = await state();
    await expect(sql(stack.urls.web, asActor(actor, `update users set role = 'approver' where id = '${target.id}'`))).rejects.toThrow(NOT_OWNER);
    await expect(sql(stack.urls.web, asActor(actor, `insert into users (email, name, role) values ('by-${actor}@redot.global', 'N', 'viewer')`))).rejects.toThrow(NOT_OWNER);
    expect(await state()).toBe(before);
  }, 60_000);
});

describe('criteria 7 and 9: who the audit row names', () => {
  test('criterion 7: a write with an actor records that id in by, plus what P-033 records', async () => {
    const [a] = await owners(1);
    const target = await addPerson(stack.owner, 'viewer');
    await sql(stack.urls.web, asActor(a!.id, `update users set role = 'approver' where id = '${target.id}'`));
    expect(await lastAudit(target.id)).toMatchObject({
      by: a!.id,
      fields: ['role'],
      old_role: 'viewer',
      new_role: 'approver',
      old_active: true,
      new_active: true,
      login: decodeURIComponent(new URL(stack.urls.web).username),
    });
  }, 60_000);

  test('criterion 9: direct SQL is audited with by null', async () => {
    const target = await addPerson(stack.owner, 'viewer');
    await sql(stack.owner, `update users set role = 'approver' where id = '${target.id}'`);
    const detail = await lastAudit(target.id);
    expect(detail.new_role).toBe('approver');
    expect(detail).toHaveProperty('by', null);
  }, 60_000);

  test('criterion 9: the command is audited with by null', async () => {
    const target = await addPerson(stack.owner, 'viewer');
    const result = await staff('role', '--email', target.email, '--role', 'approver');
    expect(result.code, result.output).toBe(0);
    expect(await lastAudit(target.id)).toHaveProperty('by', null);
  }, 60_000);

  test.each(['commit', 'rollback'])('criterion 9: after a %s, the next change on the same connection has no by', async (end) => {
    const [a] = await owners(1);
    const target = await addPerson(stack.owner, 'viewer');
    const before = await auditCount(target.id);
    const result = await psql(stack.urls.web, [
      'begin',
      `select set_config('rmp.actor', '${a!.id}', true)`,
      `update users set role = 'approver' where id = '${target.id}'`,
      end,
      `update users set role = 'owner' where id = '${target.id}'`,
    ]);
    expect(result.code, result.output).toBe(0);
    expect(await auditCount(target.id)).toBe(before + (end === 'commit' ? 2 : 1));
    expect(await lastAudit(target.id)).toHaveProperty('by', null);
  }, 60_000);
});

describe('criterion 15: the migration', () => {
  const MINE = '0006_staff_changes.sql';

  test('criterion 15: 0006 applies on 0001-0003 alone, and a later 0004 and 0005 still apply', async () => {
    const source = join(ROOT, 'db/migrations');
    expect(existsSync(join(source, MINE)), `db/migrations/${MINE}`).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'p034-'));
    const database = await createDb('staffmigrate');
    try {
      cpSync(join(ROOT, 'db'), join(dir, 'db'), { recursive: true });
      const copy = join(dir, 'db/migrations');
      for (const file of readdirSync(copy)) if (!/^000[123]_/.test(file) && file !== MINE) rmSync(join(copy, file));
      const migrate = async () => {
        const result = await run('sh', [join(dir, 'db/migrate.sh')], cleanEnv({ DATABASE_URL: database.url }));
        expect(result.code, result.output).toBe(0);
        return result.output;
      };
      expect(await migrate()).toContain(MINE);

      cpSync(join(source, '0004_client_submitted.sql'), join(copy, '0004_client_submitted.sql'));
      // P-023 has only reserved the name, so this stands in for it.
      const five = existsSync(join(source, '0005_one_approved_plan.sql'));
      if (five) cpSync(join(source, '0005_one_approved_plan.sql'), join(copy, '0005_one_approved_plan.sql'));
      else writeFileSync(join(copy, '0005_one_approved_plan.sql'), 'create table p034_stand_in (id int);\n');
      const later = await migrate();
      expect(later).toContain('0004_client_submitted.sql');
      expect(later).toContain('0005_one_approved_plan.sql');

      const id = await sql(database.url, `with a as (insert into users (email, name, role) values ('o@redot.global', 'O', 'owner') returning id) select id from a`);
      await expect(sql(database.url, `update users set active = false where id = '${id}'`)).rejects.toThrow(LAST);
      await sql(database.url, asActor(id, `insert into users (email, name, role) values ('v@redot.global', 'V', 'viewer')`));
      expect(await sql(database.url, `select detail ->> 'by' from audit_log order by id desc limit 1`)).toBe(id);
    } finally {
      await dropDb(database.name);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
