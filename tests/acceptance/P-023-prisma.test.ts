// P-023: a current Prisma that still pulls this schema, and still one approved plan per campaign.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ROOT, cleanEnv, copyRepo, createDb, dropDb, run, sql, start, until } from './P-001-helpers';

const PRISMA = ['prisma', '@prisma/client', '@prisma/adapter-pg'];
const NEW_MIGRATION = '0005_one_approved_plan.sql';
const LATE_MIGRATION = '0004_client_submitted.sql';

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const migrations = () => readdirSync(join(ROOT, 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort();

const cleanups: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

// ---------------------------------------------------------------- databases
async function emptyDb(label: string) {
  const db = await createDb(label);
  cleanups.push(() => dropDb(db.name));
  return db.url;
}

async function migrate(url: string, root = ROOT) {
  const result = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: url }), root);
  expect(result.code, result.output).toBe(0);
  return result.output;
}

/** A directory holding db/migrate.sh and every migration on this branch except `left`. */
function without(left: string) {
  const dir = mkdtempSync(join(tmpdir(), 'p023-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'db', 'migrations'), { recursive: true });
  copyFileSync(join(ROOT, 'db', 'migrate.sh'), join(dir, 'db', 'migrate.sh'));
  for (const file of migrations().filter((name) => name !== left)) {
    copyFileSync(join(ROOT, 'db', 'migrations', file), join(dir, 'db', 'migrations', file));
  }
  return dir;
}

/** `prisma db pull` in a copy of the repo, twice. Both results must be the committed schema. */
async function expectPullUnchanged(url: string) {
  const copy = copyRepo();
  cleanups.push(copy.remove);
  for (const attempt of ['first', 'second']) {
    const pulled = await run('node_modules/.bin/prisma', ['db', 'pull'], cleanEnv({ DATABASE_URL: url }), copy.dir);
    expect(pulled.code, `${attempt} db pull:\n${pulled.output}`).toBe(0);
    expect(readFileSync(join(copy.dir, 'prisma', 'schema.prisma'), 'utf8'), `${attempt} db pull`).toBe(read('prisma/schema.prisma'));
  }
}

// ---------------------------------------------------------------- plans
/** One statement through psql, with the SQLSTATE in any error. */
const attempt = (url: string, query: string) =>
  run('psql', [url, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-c', query]);

const first = async (url: string, query: string) => (await sql(url, query)).split('\n')[0]!;

async function approver(url: string) {
  return first(url, `insert into users (email, name, role)
    values ('approver-' || gen_random_uuid() || '@example.test', 'Approver', 'approver') returning id`);
}

async function client(url: string) {
  return first(url, `insert into clients (name, timezone, currency) values ('Client', 'America/Toronto', 'CAD') returning id`);
}

async function campaign(url: string, clientId: string, user: string) {
  const brief = await first(url, `insert into client_briefs (client_id, version, data, confirmed_by, confirmed_at)
    select '${clientId}', coalesce(max(version), 0) + 1, '{}', '${user}', now() from client_briefs where client_id = '${clientId}'
    returning id`);
  return first(url, `insert into campaigns (client_id, brief_id, name) values ('${clientId}', '${brief}', 'Campaign') returning id`);
}

async function plan(url: string, campaignId: string, version: number) {
  return first(url, `insert into campaign_plans (client_id, campaign_id, version, data)
    select client_id, id, ${version}, '{}' from campaigns where id = '${campaignId}' returning id`);
}

const decide = (id: string, status: string, user: string) =>
  `update campaign_plans set status = '${status}', decided_by = '${user}' where id = '${id}'`;

const statusOf = (url: string, id: string) => sql(url, `select status from campaign_plans where id = '${id}'`);

async function approve(url: string, id: string, user: string) {
  const result = await attempt(url, decide(id, 'approved', user));
  expect(result.code, result.output).toBe(0);
  expect(await statusOf(url, id)).toBe('approved');
}

async function expectSecondApprovalRefused(url: string, approved: string, second: string, user: string) {
  const result = await attempt(url, decide(second, 'approved', user));
  expect(result.code, 'a second plan was approved').not.toBe(0);
  expect(result.output).toContain('23505');
  expect(await statusOf(url, approved)).toBe('approved');
  expect(await statusOf(url, second)).toBe('proposed');
}

// ---------------------------------------------------------------- package versions
interface Manifest {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

function expectUpgraded() {
  const manifest = JSON.parse(read('package.json')) as Manifest;
  const lock = (JSON.parse(read('package-lock.json')) as { packages: Record<string, Manifest & { version?: string }> }).packages;
  const version = manifest.devDependencies.prisma!;
  const match = /^7\.(\d+)\.(\d+)$/.exec(version);
  expect(match, `prisma is "${version}", not an exact 7.x version`).not.toBeNull();
  const [minor, patch] = [Number(match![1]), Number(match![2])];
  expect(minor > 10 || (minor === 10 && patch >= 1), `prisma ${version} is below 7.10.1`).toBe(true);

  expect(manifest.dependencies['@prisma/client']).toBe(version);
  expect(manifest.dependencies['@prisma/adapter-pg']).toBe(version);
  expect(lock['']!.devDependencies.prisma).toBe(version);
  expect(lock['']!.dependencies['@prisma/client']).toBe(version);
  expect(lock['']!.dependencies['@prisma/adapter-pg']).toBe(version);
  for (const name of PRISMA) {
    const copies = Object.entries(lock).filter(([path]) => path.endsWith(`node_modules/${name}`));
    expect(copies.length, name).toBeGreaterThan(0);
    for (const [path, entry] of copies) expect(entry.version, path).toBe(version);
  }
  return manifest;
}

test('criterion 1: the three Prisma packages have one exact version, 7.10.1 or later and below 8, and no new direct packages appear', () => {
  const { dependencies, devDependencies } = expectUpgraded();
  const allowed = {
    dependencies: ['@prisma/adapter-pg', '@prisma/client', 'ajv', 'ajv-formats', 'next', 'openid-client', 'pg-boss', 'react', 'react-dom', 'tsx'],
    devDependencies: ['@types/node', '@types/react', '@types/react-dom', 'eslint', 'eslint-config-next', 'prisma', 'typescript', 'vitest'],
  };
  expect(Object.keys(dependencies).filter((name) => !allowed.dependencies.includes(name))).toEqual([]);
  expect(Object.keys(devDependencies).filter((name) => !allowed.devDependencies.includes(name))).toEqual([]);
});

test('criterion 2: prisma db pull on a freshly migrated database exits 0 and changes nothing, twice', async () => {
  const committed = read('prisma/schema.prisma');
  expect(committed).toMatch(/^model sessions \{/m);
  expect(committed).toMatch(/^\s+auth_issuer\s+String\?/m);
  expect(committed).toMatch(/^\s+auth_subject\s+String\?/m);
  const url = await emptyDb('pull');
  await migrate(url);
  await expectPullUnchanged(url);
}, 180_000);

test('criterion 3: a campaign has a list of plans, and no unique rule limits it to one', () => {
  const schema = read('prisma/schema.prisma');
  const model = (name: string) => {
    const match = new RegExp(`^model ${name} \\{\\n([\\s\\S]*?)^\\}`, 'm').exec(schema);
    expect(match, `model ${name}`).not.toBeNull();
    return match![1]!;
  };
  expect(model('campaigns')).toMatch(/^\s+campaign_plans\s+campaign_plans\[\]/m);
  const plans = model('campaign_plans');
  expect(plans).not.toMatch(/^\s+campaign_id\s.*@(unique|id)\b/m);
  const rules = [...plans.matchAll(/@@(?:unique|id)\(\[([^\]]*)\]/g)].map((m) =>
    m[1]!.split(',').map((field) => field.trim().replace(/\(.*/, '')).sort().join(','),
  );
  expect(rules).not.toContain('campaign_id');
  expect(rules).not.toContain('campaign_id,client_id');
});

test('criterion 4: prisma validate passes and prisma generate works without DATABASE_URL', async () => {
  const copy = copyRepo();
  cleanups.push(copy.remove);
  const output = join(copy.dir, 'src', 'generated', 'prisma');
  rmSync(output, { recursive: true, force: true });
  for (const command of ['validate', 'generate']) {
    const result = await run('node_modules/.bin/prisma', [command], cleanEnv(), copy.dir);
    expect(result.code, `prisma ${command}:\n${result.output}`).toBe(0);
  }
  expect(existsSync(join(output, 'client.ts'))).toBe(true);
}, 180_000);

describe('one approved plan per campaign', () => {
  let url = '';
  let user = '';

  beforeAll(async () => {
    url = await emptyDb('plans');
    await migrate(url);
    user = await approver(url);
  }, 120_000);

  test('criterion 5: approving a second plan fails with 23505 and the first stays approved', async () => {
    const id = await campaign(url, await client(url), user);
    const [one, two] = [await plan(url, id, 1), await plan(url, id, 2)];
    await approve(url, one, user);
    await expectSecondApprovalRefused(url, one, two, user);
  });

  test('criterion 6: when two connections approve different plans at the same time, exactly one succeeds', async () => {
    const id = await campaign(url, await client(url), user);
    const [one, two] = [await plan(url, id, 1), await plan(url, id, 2)];
    const session = (name: string, commands: string[]) =>
      start('psql', [url, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
        ...[`set application_name = '${name}'`, ...commands].flatMap((c) => ['-c', c])]);
    const waiting = (name: string, condition: string) => async () =>
      (await sql(url, `select count(*) from pg_stat_activity
        where datname = current_database() and application_name = '${name}' and ${condition}`)) === '1';

    // The first holds its approval uncommitted while the second tries.
    const holder = session('p023_first', ['begin', decide(one, 'approved', user), 'select pg_sleep(5)', 'commit']);
    await until('the first approval to be uncommitted', 10_000, waiting('p023_first', "wait_event = 'PgSleep'"));
    const other = session('p023_second', [decide(two, 'approved', user)]);
    await until('the second approval to wait for the first', 4_000, waiting('p023_second', "wait_event_type = 'Lock'"));

    expect(await holder.exited, holder.output()).toBe(0);
    expect(await other.exited, 'both approvals succeeded').not.toBe(0);
    expect(other.output()).toContain('23505');
    expect(await sql(url, `select id from campaign_plans where campaign_id = '${id}' and status = 'approved'`)).toBe(one);
  }, 60_000);

  test('criterion 7: a new version can be approved after the old one is replaced', async () => {
    const id = await campaign(url, await client(url), user);
    const [one, two] = [await plan(url, id, 1), await plan(url, id, 2)];
    await approve(url, one, user);
    await sql(url, decide(one, 'replaced', user));
    await approve(url, two, user);
  });

  test('criterion 7: one campaign can hold several proposed and several rejected plans', async () => {
    const id = await campaign(url, await client(url), user);
    const ids: string[] = [];
    for (const version of [1, 2, 3, 4, 5]) ids.push(await plan(url, id, version));
    await sql(url, decide(ids[0]!, 'rejected', user));
    await sql(url, decide(ids[1]!, 'rejected', user));
    await approve(url, ids[2]!, user);
    expect(await sql(url, `select status, count(*) from campaign_plans where campaign_id = '${id}' group by status order by status`))
      .toBe('approved|1\nproposed|2\nrejected|2');
  });

  test('criterion 7: two campaigns, of the same client or of different clients, each have an approved plan', async () => {
    const mine = await client(url);
    for (const owner of [mine, mine, await client(url)]) {
      await approve(url, await plan(url, await campaign(url, owner, user), 1), user);
    }
  });
});

test('criterion 8: upgrading a database with an approved plan, a linked user and a session keeps them', async () => {
  const url = await emptyDb('upgrade23');
  await migrate(url, without(NEW_MIGRATION));

  const user = await approver(url);
  await sql(url, `update users set auth_issuer = 'https://id.example.test', auth_subject = 'subject-1' where id = '${user}'`);
  await sql(url, `insert into sessions (token_hash, user_id, expires_at)
    values (decode(repeat('ab', 32), 'hex'), '${user}', now() + interval '1 day')`);
  const id = await campaign(url, await client(url), user);
  const [one, two] = [await plan(url, id, 1), await plan(url, id, 2)];
  await approve(url, one, user);

  const rows = async () => {
    const tables: string[] = [];
    for (const table of ['users', 'sessions', 'clients', 'client_briefs', 'campaigns', 'campaign_plans', 'audit_log']) {
      tables.push(await sql(url, `select to_jsonb(t) from ${table} t order by to_jsonb(t)::text`));
    }
    return tables;
  };
  const before = await rows();

  await migrate(url);
  expect(await rows()).toEqual(before);
  expect(await sql(url, 'select name from meta.migrations order by name')).toBe(migrations().join('\n'));
  await expectSecondApprovalRefused(url, one, two, user);

  const state = async () => [
    await rows(),
    await sql(url, 'select name, applied_at from meta.migrations order by name'),
    await sql(url, "select indexdef from pg_indexes where schemaname = 'public' order by indexdef"),
  ];
  const upgraded = await state();
  expect(await migrate(url)).not.toContain('Applied');
  expect(await state()).toEqual(upgraded);
}, 180_000);

test.skipIf(!migrations().includes(LATE_MIGRATION))(
  'criterion 8: applying 0004 after the other migrations gives the same db pull result',
  async () => {
    const url = await emptyDb('late');
    await migrate(url, without(LATE_MIGRATION));
    expect(await migrate(url)).toContain(`Applied ${LATE_MIGRATION}`);
    await expectPullUnchanged(url);
  },
  180_000,
);

test('criterion 9: with the new versions, the P-022 checks on overrides, the review and runtime packages pass', async () => {
  expectUpgraded();
  // P-022's checks that only read files. Its db pull and generate checks are criteria 2 and 4 here.
  const result = await run(
    'node_modules/.bin/vitest',
    ['run', 'tests/acceptance/P-022-dependencies.test.ts', '-t', 'criterion [123457]:'],
    cleanEnv({ NO_COLOR: '1' }),
  );
  expect(result.code, result.output).toBe(0);
  expect(result.output).toMatch(/Tests\s+\d+ passed/);
}, 120_000);
