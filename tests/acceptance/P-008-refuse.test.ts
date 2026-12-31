// P-008 criteria 6, 7 and 8: refusals, failed calls and repeated runs.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { config } from '../../src/agents/config';
import { itemId } from '../../src/agents/content';
import {
  brief, database, day, item, items, model, post, runs, saved, seed, unknownId, versions, write,
  type Db, type Options, type Script, type Seed,
} from './P-008-helpers';

let db: Db;
beforeAll(async () => {
  db = await database('p008x');
}, 120_000);
afterAll(async () => {
  await db?.drop();
}, 60_000);

const counts = async () => [
  await db.owner.content_items.count(),
  await db.owner.content_versions.count(),
  await db.owner.agent_runs.count(),
];

async function refused(ids: { clientId: string; planId: string }, status: string, options: Options = {}) {
  const fake = model();
  const before = await counts();
  expect(await write(db, ids, fake, options)).toEqual({ status });
  expect(fake.calls).toEqual([]);
  expect(await counts()).toEqual(before);
}

describe('criterion 6: no model call and nothing saved', () => {
  test('criterion 6: malformed, unknown and mismatched ids are bad_request', async () => {
    const mine = await seed(db);
    const other = await seed(db);
    for (const ids of [
      { ...mine, clientId: unknownId() },
      { ...mine, planId: unknownId() },
      { ...mine, clientId: 'abc' },
      { ...mine, clientId: '' },
      { ...mine, planId: "1' or '1'='1" },
      { ...mine, planId: '' },
      { clientId: mine.clientId, planId: other.planId },
      { clientId: other.clientId, planId: mine.planId },
    ]) {
      await refused(ids, 'bad_request');
    }
  });

  test.each<[string, unknown]>([
    ['negative', -1],
    ['past the end', 1],
    ['huge', 1e12],
    ['a fraction', 0.5],
    ['NaN', Number.NaN],
    ['text', '0'],
    ['a property name', 'length'],
    ['missing', null],
  ])('criterion 6: a slot that is %s is bad_request', async (_name, slot) => {
    await refused(await seed(db), 'bad_request', { slot: slot as number });
  });

  test.each<[string, string, Seed]>([
    ['a proposed plan', 'plan_not_approved', { plan: 'proposed' }],
    ['a rejected plan', 'plan_not_approved', { plan: 'rejected' }],
    ['a replaced plan', 'plan_not_approved', { plan: 'replaced' }],
    ['a finished campaign', 'campaign_done', { campaign: 'done' }],
    ['an ads slot', 'not_supported', { calendar: [item('meta_ads')] }],
    ['a slot dated yesterday', 'date_passed', { calendar: [item('facebook', day(-1))] }],
    ['an empty brief', 'bad_brief', { brief: {} }],
    ['a brief with a wrong type', 'bad_brief', { brief: brief({ capacity: { approvals_per_week: 'three' } }) }],
    ['a brief whose offers are not a list', 'bad_brief', { brief: brief({ offers: 'bread' }) }],
  ])('criterion 6: %s is %s', async (_name, status, options) => {
    await refused(await seed(db, options), status);
  });

  // The client's date, not the date in UTC.
  test.each<[string, string, string, string]>([
    ['Pacific/Auckland', '2027-03-10T12:00:00Z', '2027-03-10', 'date_passed'],
    ['Pacific/Auckland', '2027-03-10T12:00:00Z', '2027-03-11', 'done'],
    ['America/Vancouver', '2027-03-11T03:00:00Z', '2027-03-10', 'done'],
    ['America/Vancouver', '2027-03-11T03:00:00Z', '2027-03-09', 'date_passed'],
  ])('criterion 6: in %s at %s, a slot dated %s is %s', async (timezone, now, date, status) => {
    const ids = await seed(db, { timezone, calendar: [item('facebook', date)] });
    if (status === 'done') expect(await write(db, ids, model(), { now: new Date(now) })).toEqual({ status });
    else await refused(ids, status, { now: new Date(now) });
  });

  test.each(['not_set_up', 'bad_provider'] as const)('criterion 6: a provider problem is %s', async (problem) => {
    await refused(await seed(db), problem, { problem });
  });
});

describe('criterion 7: a failed model call saves nothing', () => {
  const quick = {
    ...config,
    agents: Object.fromEntries(Object.entries(config.agents).map(([name, a]) => [name, { ...a, timeoutMs: 500 }])),
  };
  const wrong = post({ text: 'It cures anything' });
  const down = new Error('down');

  test.each<[string, string, Script, number]>([
    ['the writer fails', 'model_error', { writer: [down] }, 1],
    ['the critic fails', 'model_error', { critic: [down] }, 2],
    ['the rewrite fails', 'model_error', { writer: [wrong, down] }, 3],
    ['the writer hangs', 'timeout', { writer: ['hang'] }, 1],
    ['the critic hangs', 'timeout', { critic: ['hang'] }, 2],
    ['the rewrite hangs', 'timeout', { writer: [wrong, 'hang'] }, 3],
    ['the writer gives unusable output', 'bad_output', { writer: [{ nonsense: true }] }, 2],
    ['the critic gives unusable output', 'bad_output', { critic: [{ nonsense: true }] }, 3],
    ['the rewrite is unusable', 'bad_output', { writer: [wrong, { nonsense: true }] }, 4],
  ])('criterion 7: when %s the status is %s, and a later run works', async (_name, status, script, calls) => {
    const ids = await seed(db);
    const fake = model(script);
    expect(await write(db, ids, fake, { config: quick })).toEqual({ status });
    expect(fake.calls).toHaveLength(calls);
    expect(await items(db, ids)).toEqual([]);
    expect(await versions(db, ids)).toEqual([]);
    expect((await runs(db, ids)).filter((r) => r.status === 'running')).toEqual([]);

    expect(await write(db, ids)).toEqual({ status: 'done' });
    expect(await items(db, ids)).toHaveLength(1);
    expect(await versions(db, ids)).toHaveLength(1);
  });

  test.each<[string, Seed]>([
    ['cap_reached', { client: { monthly_llm_cap_cents: 0 } }],
    ['kill_switch', { client: { kill_switch: true } }],
  ])('criterion 7: %s ends the run with no call and nothing saved', async (status, options) => {
    await refused(await seed(db, options), status);
  });
});

describe('criterion 8: one draft for a slot', () => {
  test('criterion 8: a slot already written is already_written with no call', async () => {
    const ids = await seed(db);
    expect(await write(db, ids)).toEqual({ status: 'done' });
    const first = await saved(db, ids);
    await refused(ids, 'already_written');
    expect(await saved(db, ids)).toEqual(first);
  });

  test('criterion 8: two runs at once save one item and one version', async () => {
    for (let round = 0; round < 3; round++) {
      const ids = await seed(db);
      // Holds both writers until each run has asked, or for a second if one never does.
      let arrived = 0;
      let release!: () => void;
      const both = new Promise<void>((resolve) => (release = resolve));
      const before = async (agent: string) => {
        if (agent === 'critic') return;
        if (++arrived === 2) release();
        await Promise.race([both, new Promise((resolve) => setTimeout(resolve, 1000))]);
      };
      const results = await Promise.all(
        [db.agent, db.agent2].map((as) => write(db, ids, model({ before }), { as })),
      );
      expect(results.map((r) => r.status).sort()).toEqual(['already_written', 'done']);
      expect((await items(db, ids)).map((r) => r.id)).toEqual([itemId(ids.planId, 0)]);
      expect(await versions(db, ids)).toHaveLength(1);
    }
  });
});
