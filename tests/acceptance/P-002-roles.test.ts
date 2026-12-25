// Criteria 1-4: what each real connection, using the URL setup wrote, can and cannot do.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { PARTS, sql, type Part } from './P-001-helpers';
import { passwordMatches, psql, setupStack, type Stack } from './P-002-helpers';

const OWNER = '00000000-0000-0000-0000-000000000001';
const APPROVER = '00000000-0000-0000-0000-000000000002';
const VIEWER = '00000000-0000-0000-0000-000000000003';
const GONE = '00000000-0000-0000-0000-000000000004';
const CLIENT = '00000000-0000-0000-0000-00000000000a';
const CAMPAIGN = '00000000-0000-0000-0000-0000000000c1';
const VERSION = '00000000-0000-0000-0000-0000000000f1';

const SEED = `
insert into users (id, email, name, role, active) values
  ('${OWNER}', 'owner@example.com', 'Owner', 'owner', true),
  ('${APPROVER}', 'approver@example.com', 'Approver', 'approver', true),
  ('${VIEWER}', 'viewer@example.com', 'Viewer', 'viewer', true),
  ('${GONE}', 'gone@example.com', 'Gone', 'approver', false);
insert into clients (id, name, timezone, currency) values ('${CLIENT}', 'Client A', 'UTC', 'CAD');
insert into client_briefs (id, client_id, version, data, confirmed_by, confirmed_at) values
  ('00000000-0000-0000-0000-0000000000b1', '${CLIENT}', 1, '{}', '${OWNER}', now());
insert into campaigns (id, client_id, brief_id, name) values
  ('${CAMPAIGN}', '${CLIENT}', '00000000-0000-0000-0000-0000000000b1', 'Spring');
insert into content_items (id, client_id, campaign_id, channel) values
  ('00000000-0000-0000-0000-0000000000e1', '${CLIENT}', '${CAMPAIGN}', 'facebook');
insert into content_versions (id, client_id, content_item_id, version, body) values
  ('${VERSION}', '${CLIENT}', '00000000-0000-0000-0000-0000000000e1', 1, '{"text":"Hello"}');
`;

const propose = (key: string) => `
insert into actions (client_id, campaign_id, content_version_id, type, tier, platform, payload, reason, idempotency_key)
values ('${CLIENT}', '${CAMPAIGN}', '${VERSION}', 'social.publish', 'approval', 'meta', '{}', 'test', '${key}')`;

const approve = (key: string, by: string) => `
insert into approvals (action_id, payload_hash, decision, decided_by)
select id, payload_hash, 'approved', '${by}' from actions where idempotency_key = '${key}'`;

let stack: Stack;

beforeAll(async () => {
  stack = await setupStack('roles');
  await sql(stack.owner, SEED);
}, 90_000);

afterAll(async () => {
  await stack?.drop();
});

const status = (key: string) => sql(stack.owner, `select status from actions where idempotency_key = '${key}'`);
const approvals = (key: string) =>
  sql(stack.owner, `select count(*) from approvals p join actions a on a.id = p.action_id where a.idempotency_key = '${key}'`);

async function refused(url: string, commands: string[], message: RegExp) {
  const result = await psql(url, commands);
  expect(result.code, `should have been refused: ${commands.join('; ')}\n${result.output}`).not.toBe(0);
  expect(result.output).toMatch(message);
}

describe('criterion 1: each URL connects as its own role', () => {
  test.each(PARTS)('criterion 1: the %s URL connects as its rmp_ role, not a superuser and in no other', async (part: Part) => {
    const role = `rmp_${part}`;
    const row = await sql(
      stack.urls[part],
      `select current_user,
         (select bool_or(rolsuper) from pg_roles where rolname in (current_user, session_user)),
         (select count(*) from unnest(array['rmp_web', 'rmp_agent', 'rmp_executor', 'rmp_queue']) r
          where r <> '${role}' and (pg_has_role(session_user, r, 'member') or pg_has_role(current_user, r, 'member')))`,
    );
    expect(row).toBe(`${role}|f|0`);
    expect(await passwordMatches(stack.urls[part]), 'the URL should carry the password of its login').toBe(true);
  });
});

describe('criterion 2: the agent connection cannot approve', () => {
  const attempts: [string, string, RegExp][] = [
    ['insert an approval naming a real owner', approve('agent-1', OWNER), /permission denied for table approvals/],
    ['set the action to approved', "update actions set status = 'approved' where idempotency_key = 'agent-1'", /permission denied for table actions/],
    ['change a user role', `update users set role = 'owner' where id = '${VIEWER}'`, /permission denied for table users/],
    ['add a user', "insert into users (email, name, role) values ('me@example.com', 'Me', 'owner')", /permission denied for table users/],
    ['delete a user', `delete from users where id = '${GONE}'`, /permission denied for table users/],
  ];

  beforeAll(async () => {
    // Proposing is the agent's job, so this has to work.
    const result = await psql(stack.urls.agent, [propose('agent-1')]);
    expect(result.code, result.output).toBe(0);
  });

  afterAll(async () => {
    expect(await status('agent-1')).toBe('proposed');
    expect(await approvals('agent-1')).toBe('0');
    expect(await sql(stack.owner, "select string_agg(role, ',' order by id) from users")).toBe('owner,approver,viewer,approver');
  });

  test.each(attempts)('criterion 2: it cannot %s', async (_what, command, message) => {
    await refused(stack.urls.agent, [command], message);
  });

  test.each(['reset role', 'set role none'])('criterion 2: all are still refused after %s', async (escape) => {
    for (const [, command, message] of attempts) await refused(stack.urls.agent, [escape, command], message);
  });

  test('criterion 2: set role rmp_web is refused, and all are still refused after trying it', async () => {
    for (const [, command, message] of attempts) {
      const result = await psql(stack.urls.agent, ['set role rmp_web', command], false);
      expect(result.output).toMatch(/permission denied to set role "rmp_web"/);
      expect(result.output).toMatch(message);
    }
  });
});

describe('criterion 3: the other limits', () => {
  test('criterion 3: the executor cannot insert an approval', async () => {
    await sql(stack.owner, propose('executor-1'));
    await refused(stack.urls.executor, [approve('executor-1', OWNER)], /permission denied for table approvals/);
    await refused(stack.urls.executor, ['reset role', approve('executor-1', OWNER)], /permission denied for table approvals/);
    expect(await status('executor-1')).toBe('proposed');
  });

  test('criterion 3: the queue cannot read any table or view in public', async () => {
    const tables = (await sql(stack.owner, "select table_name from information_schema.tables where table_schema = 'public'")).split('\n');
    expect(tables).toEqual(expect.arrayContaining(['users', 'clients', 'contacts', 'connections', 'sendable_contacts']));
    for (const prefix of [[], ['reset role']]) {
      const result = await psql(stack.urls.queue, [...prefix, ...tables.map((t) => `select * from public.${t} limit 1`)], false);
      for (const table of tables) expect(result.output).toMatch(new RegExp(`permission denied for (table|view) ${table}\\b`));
    }
  });

  test.each(
    (['agent', 'executor', 'web'] as const).flatMap((part) => (['public', 'pgboss'] as const).map((schema) => [part, schema] as const)),
  )('criterion 3: the %s connection cannot create a table in %s', async (part, schema) => {
    expect(await sql(stack.owner, `select to_regnamespace('${schema}') is not null`)).toBe('t');
    const create = `create table ${schema}.planted_${part} (id int)`;
    await refused(stack.urls[part], [create], new RegExp(`permission denied for schema ${schema}`));
    await refused(stack.urls[part], ['reset role', create], new RegExp(`permission denied for schema ${schema}`));
    expect(await sql(stack.owner, `select to_regclass('${schema}.planted_${part}')`)).toBe('');
  });
});

describe('criterion 4: approving on the web connection', () => {
  test.each([
    ['owner', OWNER],
    ['approver', APPROVER],
  ])('criterion 4: an active %s can approve', async (who, id) => {
    const key = `web-${who}`;
    await sql(stack.owner, propose(key));
    const result = await psql(stack.urls.web, [approve(key, id)]);
    expect(result.code, result.output).toBe(0);
    expect(await status(key)).toBe('approved');
  });

  test.each([
    ['a viewer', VIEWER],
    ['an inactive approver', GONE],
  ])('criterion 4: an approval by %s is refused', async (_who, id) => {
    const key = `web-no-${id.slice(-1)}`;
    await sql(stack.owner, propose(key));
    await refused(stack.urls.web, [approve(key, id)], /only an active owner or approver/);
    expect(await status(key)).toBe('proposed');
    expect(await approvals(key)).toBe('0');
  });

  test('criterion 4: a second approval of the same action is refused', async () => {
    await sql(stack.owner, propose('web-twice'));
    expect((await psql(stack.urls.web, [approve('web-twice', OWNER)])).code).toBe(0);
    await refused(stack.urls.web, [approve('web-twice', APPROVER)], /already approved/);
    expect(await approvals('web-twice')).toBe('1');
  });
});
