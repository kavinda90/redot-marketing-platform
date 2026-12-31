// P-053 criteria 6, 13 and 14: the built app queues, and the real worker plans. The worker's fetch is replaced
// (P-053-fake-fetch.mjs), so the key is a sentinel and no provider is reached.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { sql, until } from './P-001-helpers';
import { brief, plan, seed, type Ids } from './P-006-helpers';
import { closeEnvironment, decideInDb, environment, planPath, type Env } from './P-007-helpers';
import { KEY, failed, fresh, jobs, planAgain, startPlanning, campaigns, view, withWorker } from './P-053-helpers';

let env: Env;
const dir = mkdtempSync(join(tmpdir(), 'p053-'));
let logs = 0;

beforeAll(async () => {
  env = await environment('p053worker');
  await withWorker(env, {}, async () => {});
}, 500_000);
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await closeEnvironment(env);
}, 60_000);
beforeEach(() => sql(env.w.stack.owner, `delete from pgboss.job where data ? 'campaignId'`));

const SENTINEL_BRIEF = brief({ audience: [{ who: 'SENTINELbriefword', problem: 'p' }] });

function fake(extra: Record<string, string> = {}) {
  const log = join(dir, `calls-${(logs += 1)}`);
  const vars = { [KEY]: 'SENTINELkey', FAKE_LOG: log, FAKE_PLAN: JSON.stringify(plan({ summary: 'SENTINELplan' })), ...extra };
  const calls = () => {
    try {
      return readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { agent: string; input: Record<string, unknown> });
    } catch {
      return [];
    }
  };
  return { vars, calls };
}

async function finished(clientId: string, count = 1) {
  const done = async () => (await jobs(env, clientId)).filter((j) => j.state === 'completed' || j.state === 'failed');
  await until(`${count} finished job(s)`, 60_000, async () => (await done()).length >= count);
  return (await done())[count - 1]!;
}

async function started(options = {}): Promise<Ids> {
  const { clientId } = await fresh(env, options);
  const reply = await startPlanning(env, clientId);
  expect(reply.status, reply.text).toBe(303);
  return { clientId, campaignId: (await campaigns(env, clientId))[0]!.id };
}

const versions = (ids: Ids) =>
  env.db.owner.campaign_plans.findMany({ where: { campaign_id: ids.campaignId }, orderBy: { version: 'asc' } });
const runCount = (ids: Ids) => env.db.owner.agent_runs.count({ where: { client_id: ids.clientId } });

test('criterion 6: the job saves a plan, then after a send back the next version, with the old plan and note', async () => {
  const model = fake();
  const ids = await started({ brief: SENTINEL_BRIEF });
  await withWorker(env, model.vars, async (output) => {
    const first = await finished(ids.clientId);
    expect(first).toMatchObject({ state: 'completed', retry_limit: 0 });
    expect(first.data).toEqual(ids);
    expect(first.output).toEqual({ status: 'done' });
    const [one] = await versions(ids);
    expect(one).toMatchObject({ version: 1, status: 'proposed' });
    expect((await view(env, planPath(ids))).text).toContain('SENTINELplan');
    const before = model.calls().length;

    await decideInDb(env, one!.id, 'rejected', 'SENTINELnote');
    expect((await planAgain(env, ids, 1)).status).toBe(303);
    expect((await finished(ids.clientId, 2)).output).toEqual({ status: 'done' });
    expect((await versions(ids)).map((p) => [p.version, p.status])).toEqual([[1, 'rejected'], [2, 'proposed']]);
    const lead = model.calls().slice(before).find((c) => c.agent === 'lead')!;
    expect(lead.input.rejected_plan).toEqual({ plan: one!.data, note: 'SENTINELnote' });
    // criterion 14
    expect(output()).not.toContain('SENTINEL');
    expect(await env.db.owner.actions.count({ where: { client_id: ids.clientId } })).toBe(0);
  });
}, 150_000);

test('criterion 6: a failed model call is not retried, and Plan again from a new page then works', async () => {
  const ids = await started();
  const broken = fake({ FAKE_FAIL: '1' });
  await withWorker(env, broken.vars, async (output) => {
    const job = await finished(ids.clientId);
    expect(job).toMatchObject({ state: 'completed', retry_limit: 0, retry_count: 0 });
    expect(job.output).toEqual({ status: 'model_error' });
    expect(output()).not.toContain('SENTINEL');
  });
  expect(broken.calls()).toHaveLength(1);
  const seen = await view(env, planPath(ids));
  expect(seen.text).toContain(failed('something went wrong while planning'));
  expect(seen.planning).toEqual(['Start planning']);

  expect((await planAgain(env, ids, 0)).status).toBe(303);
  await withWorker(env, fake().vars, async () => {
    expect((await finished(ids.clientId, 2)).output).toEqual({ status: 'done' });
  });
  expect((await versions(ids)).map((p) => p.version)).toEqual([1]);
}, 150_000);

test('criteria 6, 7 and 14: a crash is not retried, and no database error text is logged, stored or shown', async () => {
  const ids = await started({ brief: SENTINEL_BRIEF });
  await sql(
    env.w.stack.owner,
    `create function p053_crash() returns trigger language plpgsql as $f$ begin raise exception 'SENTINELdberror'; end $f$;
     create trigger p053_crash before insert on campaign_plans for each row execute function p053_crash()`,
  );
  try {
    await withWorker(env, fake().vars, async (output) => {
      const job = await finished(ids.clientId);
      expect(job).toMatchObject({ state: 'failed', retry_limit: 0, retry_count: 0 });
      expect(JSON.stringify(job.output)).not.toContain('SENTINEL');
      expect(output()).not.toContain('SENTINEL');
    });
  } finally {
    await sql(env.w.stack.owner, 'drop trigger p053_crash on campaign_plans; drop function p053_crash()');
  }
  const seen = await view(env, planPath(ids));
  expect(seen.text).toContain(failed('something went wrong while planning'));
  expect(seen.planning).toEqual(['Start planning']);
}, 150_000);

describe('criterion 13: the job ends with the reason and no model call', () => {
  test.each([
    ['the kill switch is on', { client: { kill_switch: true } }, {}, 'kill_switch', 'the kill switch is on'],
    ['the AI cap is reached', { client: { monthly_llm_cap_cents: 0 } }, {}, 'cap_reached', 'the monthly AI cap is reached'],
    ['there is no AI key', {}, { [KEY]: '' }, 'not_set_up', 'AI is not set up'],
  ])('criterion 13: %s', async (_name, options, vars, status, reason) => {
    // Made with the switch off and room under the cap: the job is queued either way.
    const ids = await seed(env.db, options);
    expect((await planAgain(env, ids, 0)).status).toBe(303);
    const model = fake(vars);
    await withWorker(env, model.vars, async () => {
      expect((await finished(ids.clientId)).output).toEqual({ status });
    });
    expect(model.calls()).toEqual([]);
    expect(await runCount(ids)).toBe(0);
    expect(await versions(ids)).toEqual([]);
    expect((await view(env, planPath(ids))).text).toContain(failed(reason));
  }, 120_000);
});
