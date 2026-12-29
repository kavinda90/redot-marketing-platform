// P-043 criteria 3 and 11 to 13: what the database keeps by itself, and the migration.
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ROOT, cleanEnv, createDb, dropDb, run, sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { addPerson, type Person } from './P-033-helpers';
import { audits } from './P-043-helpers';

let stack: Stack;
let owner: Person;
let approver: Person;
let viewer: Person;
let gone: Person;

beforeAll(async () => {
  stack = await setupStack('p043db');
  owner = await addPerson(stack.owner, 'owner');
  approver = await addPerson(stack.owner, 'approver');
  viewer = await addPerson(stack.owner, 'viewer');
  gone = await addPerson(stack.owner, 'approver', { active: false });
}, 120_000);
afterAll(async () => {
  await stack?.drop();
}, 60_000);

const newClient = async (url = stack.owner) => {
  const id = randomUUID();
  await sql(url, `insert into clients (id, name, timezone, currency) values ('${id}', 'C ${id}', 'UTC', 'CAD')`);
  return id;
};
const insert = (client: string, version = 1, by?: string, id: string = randomUUID()) =>
  `insert into client_briefs (id, client_id, version, data, confirmed_by, confirmed_at)
   values ('${id}', '${client}', ${version}, '{"a":"SENTINELcontent"}', ${by ? `'${by}', now()` : 'null, null'})`;
async function brief(by?: string) {
  const client = await newClient();
  const id = randomUUID();
  await sql(stack.owner, insert(client, 1, by, id));
  return { client, id };
}
const confirm = (id: string, by: string) => `update client_briefs set confirmed_by = '${by}', confirmed_at = now() where id = '${id}'`;
const row = (id: string) => sql(stack.owner, `select to_jsonb(b) from client_briefs b where id = '${id}'`);

describe('criterion 11: fixed columns and who may confirm', () => {
  const changes: [string, () => string | Promise<string>][] = [
    ['id', () => `id = '${randomUUID()}'`],
    ['data', () => `data = '{"a":"other"}'`],
    ['client_id', async () => `client_id = '${await newClient()}'`],
    ['version', () => 'version = 2'],
  ];

  test.each(changes)('criterion 11: %s cannot change on an unconfirmed version', async (_column, change) => {
    const { id } = await brief();
    const before = await row(id);
    const set = await change();
    for (const url of [stack.owner, stack.urls.web]) {
      await expect(sql(url, `update client_briefs set ${set} where id = '${id}'`)).rejects.toThrow(/cannot change/);
    }
    // Nor in the same statement that confirms it.
    await expect(
      sql(stack.owner, `update client_briefs set ${set}, confirmed_by = '${owner.id}', confirmed_at = now() where id = '${id}'`),
    ).rejects.toThrow(/cannot change/);
    expect(await row(id)).toBe(before);
  });

  test.each(changes)('criterion 11: %s cannot change on a confirmed version', async (_column, change) => {
    const { id } = await brief(owner.id);
    const before = await row(id);
    await expect(sql(stack.owner, `update client_briefs set ${await change()} where id = '${id}'`)).rejects.toThrow(/cannot change/);
    expect(await row(id)).toBe(before);
  });

  test('criterion 11: a confirmed row cannot be updated at all', async () => {
    const { client, id } = await brief(owner.id);
    const before = await row(id);
    for (const set of [
      'confirmed_by = null, confirmed_at = null', `confirmed_by = '${approver.id}'`, 'confirmed_at = now()', 'created_at = now()', 'version = version',
    ]) {
      await expect(sql(stack.owner, `update client_briefs set ${set} where id = '${id}'`), set).rejects.toThrow(/cannot change/);
    }
    expect(await row(id)).toBe(before);
    expect(await audits(stack.owner, client)).toHaveLength(1);
  });

  test('criterion 11: only an active owner or approver can be confirmed_by', async () => {
    const { client, id } = await brief();
    for (const by of [viewer.id, gone.id, randomUUID()]) {
      await expect(sql(stack.owner, confirm(id, by))).rejects.toThrow(/owner or approver/);
      await expect(sql(stack.owner, insert(client, 2, by))).rejects.toThrow(/owner or approver/);
    }
    await sql(stack.owner, confirm(id, approver.id));
  });
});

describe('criteria 3 and 12: the audit row', () => {
  test.each(['owner', 'web'] as const)('criterion 3: an update that confirms, by the %s login, writes one row', async (login) => {
    const { client, id } = await brief();
    await sql(login === 'web' ? stack.urls.web : stack.owner, confirm(id, approver.id));
    const written = await audits(stack.owner, client);
    expect(written).toMatchObject([{ client_id: client, subject: id }]);
    expect(written[0]!.detail).toEqual({ by: approver.id });
  });

  test.each(['owner', 'web'] as const)('criterion 12: a brief inserted already confirmed, by the %s login, writes one row', async (login) => {
    const client = await newClient();
    const id = randomUUID();
    await sql(login === 'web' ? stack.urls.web : stack.owner, insert(client, 1, owner.id, id));
    const written = await audits(stack.owner, client);
    expect(written).toMatchObject([{ client_id: client, subject: id }]);
    expect(written[0]!.detail).toEqual({ by: owner.id });
  });

  test('criterion 12: one statement that confirms two versions writes one row each', async () => {
    const { client } = await brief();
    await sql(stack.owner, insert(client, 2));
    await sql(stack.owner, `update client_briefs set confirmed_by = '${owner.id}', confirmed_at = now() where client_id = '${client}'`);
    expect(new Set((await audits(stack.owner, client)).map((a) => a.subject)).size).toBe(2);
  });

  test('criterion 12: an unconfirmed insert, a refused confirm and a rolled back one write none', async () => {
    const { client, id } = await brief();
    await sql(stack.owner, `update client_briefs set created_at = created_at where id = '${id}'`);
    await expect(sql(stack.owner, confirm(id, viewer.id))).rejects.toThrow();
    await sql(stack.owner, `begin; ${confirm(id, owner.id)}; rollback`);
    await sql(stack.owner, `begin; ${insert(client, 2, owner.id)}; rollback`);
    expect(await audits(stack.owner, client)).toEqual([]);
    // The same confirm, committed, does write one.
    await sql(stack.owner, confirm(id, owner.id));
    expect(await audits(stack.owner, client)).toHaveLength(1);
  });
});

describe('criterion 13: the migration', () => {
  const source = join(ROOT, 'db/migrations');
  const mine = () => {
    const found = readdirSync(source).filter((name) => /^\d{4}_.*confirm.*\.sql$/.test(name));
    expect(found, 'one migration for confirming the brief').toHaveLength(1);
    return found[0]!;
  };
  /** Every grant and column in the public schema, except the functions' own, checked apart. */
  const grants = (url: string) =>
    sql(
      url,
      `select string_agg(line, E'\\n' order by line) from (
         select 'table ' || c.relname || ' ' || coalesce(c.relacl::text, '') as line from pg_class c where c.relnamespace = 'public'::regnamespace
         union all select 'column ' || c.relname || '.' || a.attname || ' ' || coalesce(a.attacl::text, '') from pg_attribute a
           join pg_class c on c.oid = a.attrelid where c.relnamespace = 'public'::regnamespace and a.attnum > 0
         union all select 'schema ' || coalesce(nspacl::text, '') from pg_namespace where nspname = 'public') t`,
    );
  /** Who besides the owner may run any function in public. */
  const runnable = (url: string) =>
    sql(
      url,
      `select string_agg(p.proname || ' ' || coalesce(r.rolname, 'public'), ',' order by p.proname, r.rolname)
       from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
       left join pg_roles r on r.oid = x.grantee
       where p.pronamespace = 'public'::regnamespace and x.grantee <> p.proowner`,
    );

  test('criterion 13: applies on 0001 alone, adds no grants, and the others still apply after it', async () => {
    const MINE = mine();
    const dir = mkdtempSync(join(tmpdir(), 'p043-'));
    const database = await createDb('p043migrate');
    try {
      cpSync(join(ROOT, 'db'), join(dir, 'db'), { recursive: true });
      const copy = join(dir, 'db/migrations');
      rmSync(copy, { recursive: true });
      const add = (name: string) => cpSync(join(source, name), join(copy, name));
      const migrate = async () => {
        const result = await run('sh', [join(dir, 'db/migrate.sh')], cleanEnv({ DATABASE_URL: database.url }));
        expect(result.code, result.output).toBe(0);
        return result.output;
      };
      add('0001_init.sql');
      await migrate();
      const before = { grants: await grants(database.url), runnable: await runnable(database.url) };
      add(MINE);
      expect(await migrate()).toContain(MINE);
      expect(await grants(database.url)).toBe(before.grants);
      expect(await runnable(database.url)).toBe(before.runnable);

      for (const name of readdirSync(source)) if (name !== '0001_init.sql' && name !== MINE) add(name);
      await migrate();

      // The rules hold on this database too.
      const by = randomUUID();
      await sql(database.url, `insert into users (id, email, name, role) values ('${by}', 'o@example.com', 'O', 'owner')`);
      const client = await newClient(database.url);
      await sql(database.url, insert(client, 1, by));
      expect(await audits(database.url, client)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await dropDb(database.name);
    }
  }, 120_000);

  test('criterion 13: its functions are security definer with a fixed search_path, and public cannot run them', async () => {
    const found = JSON.parse(
      await sql(
        stack.owner,
        `select json_agg(t) from (select proname, prosecdef, proconfig,
           exists (select from aclexplode(coalesce(proacl, acldefault('f', proowner))) x where x.grantee = 0) as public
         from pg_proc where pronamespace = 'public'::regnamespace and proname in ('brief_rules', 'brief_confirmed') order by proname) t`,
      ),
    ) as { proname: string; prosecdef: boolean; proconfig: string[]; public: boolean }[];
    expect(found.map((f) => f.proname)).toEqual(['brief_confirmed', 'brief_rules']);
    for (const f of found) {
      expect(f, f.proname).toMatchObject({ prosecdef: true, public: false });
      expect(f.proconfig, f.proname).toContain('search_path=public, pg_temp');
    }
  });

  test('criterion 13: rmp_agent cannot confirm, by update or insert', async () => {
    mine();
    const { client, id } = await brief();
    await expect(sql(stack.urls.agent, confirm(id, owner.id))).rejects.toThrow(/permission denied/);
    await expect(sql(stack.urls.agent, insert(client, 2, owner.id))).rejects.toThrow(/permission denied/);
    expect(await audits(stack.owner, client)).toEqual([]);
  });
});
