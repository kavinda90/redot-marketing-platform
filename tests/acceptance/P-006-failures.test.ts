// P-006 criteria 6, 7, 8 and 11 (second half): refusals, failed calls, repeated runs and what is logged.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { config } from '../../src/agents/config';
import {
  adsBrief, brief, database, day, model, oldPlan, plan, planning, plans, runs, seed, unknownId,
  type Agent, type Db, type Ids, type Script, type Seed,
} from './P-006-helpers';

let db: Db;
beforeAll(async () => {
  db = await database('p006x');
}, 120_000);
afterAll(async () => {
  await db?.drop();
}, 60_000);

async function refusedWithoutACall(ids: Ids, status: string, problem?: 'not_set_up' | 'bad_provider') {
  const fake = model();
  const before = await db.owner.campaign_plans.count();
  const calls = await db.owner.agent_runs.count();
  expect(await planning(db, ids, fake, { problem })).toEqual({ status });
  expect(fake.calls).toEqual([]);
  expect(await db.owner.campaign_plans.count()).toBe(before);
  expect(await db.owner.agent_runs.count()).toBe(calls);
}

describe('criterion 6: no model call and no plan', () => {
  test('criterion 6: unknown, malformed and mismatched ids are bad_request', async () => {
    const mine = await seed(db);
    const other = await seed(db);
    for (const ids of [
      { ...mine, clientId: unknownId() },
      { ...mine, campaignId: unknownId() },
      { ...mine, clientId: 'abc' },
      { ...mine, campaignId: "1' or '1'='1" },
      { ...mine, campaignId: '' },
      { clientId: mine.clientId, campaignId: other.campaignId },
    ]) {
      await refusedWithoutACall(ids, 'bad_request');
    }
  });

  test.each<[string, string, Seed]>([
    ['an active campaign', 'not_planning', { status: 'active' }],
    ['a paused campaign', 'not_planning', { status: 'paused' }],
    ['a finished campaign', 'not_planning', { status: 'done' }],
    ['an unconfirmed brief', 'brief_not_confirmed', { confirmed: false }],
    ['a brief with a section missing', 'bad_brief', { brief: { ...brief(), capacity: undefined } }],
    ['an empty brief', 'bad_brief', { brief: {} }],
    ['a brief with a wrong type', 'bad_brief', { brief: brief({ capacity: { approvals_per_week: 'three' } }) }],
    ['a passed deadline', 'deadline_passed', { brief: brief({ goal: { deadline: day(-1) } }) }],
    ['only ads that are not allowed', 'no_channels', { brief: adsBrief({ channels: { available: ['meta_ads'] } }) }],
  ])('criterion 6: %s is %s', async (_name, status, options) => {
    // JSON drops the undefined section.
    const data = options.brief && (JSON.parse(JSON.stringify(options.brief)) as Record<string, unknown>);
    await refusedWithoutACall(await seed(db, { ...options, brief: data }), status);
  });

  test.each(['not_set_up', 'bad_provider'] as const)('criterion 6: a provider problem is %s', async (problem) => {
    await refusedWithoutACall(await seed(db), problem, problem);
  });
});

describe('criterion 7: a failed agent call', () => {
  const channels = () => brief({ channels: { available: ['facebook', 'email'] } });

  async function failed(status: string, script: Script, options: Seed = {}, timeoutMs?: number) {
    const ids = await seed(db, { brief: channels(), ...options });
    const fake = model(script);
    const quick = timeoutMs
      ? {
          ...config,
          agents: Object.fromEntries(Object.entries(config.agents).map(([name, a]) => [name, { ...a, timeoutMs }])),
        }
      : undefined;
    expect(await planning(db, ids, fake, { config: quick })).toEqual({ status });
    expect(await plans(db, ids)).toEqual([]);
    expect((await runs(db, ids)).filter((r) => r.status === 'running')).toEqual([]);
    return fake;
  }

  test.each<[string, Seed]>([
    ['cap_reached', { client: { monthly_llm_cap_cents: 0 } }],
    ['kill_switch', { client: { kill_switch: true } }],
  ])('criterion 7: %s ends the run with no call', async (status, options) => {
    const fake = await failed(status, {}, options);
    expect(fake.calls).toEqual([]);
  });

  test.each<Agent>(['content', 'email'])('criterion 7: a %s model error stops before the lead', async (agent) => {
    const fake = await failed('model_error', { [agent]: [new Error('down')] });
    expect(fake.of('lead')).toEqual([]);
    expect(fake.of('critic')).toEqual([]);
  });

  test('criterion 7: a strategist that hangs is a timeout', async () => {
    const fake = await failed('timeout', { email: ['hang'] }, {}, 500);
    expect(fake.of('lead')).toEqual([]);
  });

  test('criterion 7: unusable output twice is bad_output', async () => {
    const fake = await failed('bad_output', { content: [{ nonsense: true }] });
    expect(fake.of('lead')).toEqual([]);
  });

  test('criterion 7: it returns only after every parallel call has ended', async () => {
    let finished = false;
    await failed('model_error', {
      content: [new Error('down')],
      before: async (agent) => {
        if (agent !== 'email') return;
        await new Promise((resolve) => setTimeout(resolve, 700));
        finished = true;
      },
    });
    expect(finished).toBe(true);
  });

  test('criterion 7: of two failures, content is reported before email', async () => {
    await failed('bad_output', {
      content: [{ nonsense: true }],
      email: [new Error('down')],
    });
  });

  test('criterion 7: a lead failure means no critic call', async () => {
    const fake = await failed('model_error', { lead: [new Error('down')] });
    expect(fake.of('critic')).toEqual([]);
  });

  test('criterion 7: a critic failure saves no plan', async () => {
    const fake = await failed('model_error', { critic: [new Error('down')] });
    expect(fake.of('lead')).toHaveLength(1);
  });

  const left = plan({ channels_left_out: [{ channel: 'email', why: 'w' }], channels: [plan().channels[0]], calendar: [plan().calendar[0]] });

  test('criterion 7: a failed fix call saves no plan, even if the first plan passed the checks', async () => {
    const critic = [{ problems: [{ problem: 'Cold', brief_section: 'brand' }] }];
    const fake = await failed('model_error', { lead: [left, new Error('down')], critic });
    expect(fake.of('lead')).toHaveLength(2);
  });
});

describe('criterion 8: one plan', () => {
  test.each(['proposed', 'approved'] as const)('criterion 8: with a %s plan it is already_planned', async (status) => {
    const ids = await seed(db);
    await oldPlan(db, ids, status, plan());
    await refusedWithoutACall(ids, 'already_planned');
  });

  test('criterion 8: the latest version decides, not an older rejected one', async () => {
    const ids = await seed(db);
    await oldPlan(db, ids, 'rejected', plan(), 'no');
    await oldPlan(db, ids, 'proposed', plan());
    await refusedWithoutACall(ids, 'already_planned');
  });

  test('criterion 8: the same run a second time makes no call', async () => {
    const ids = await seed(db);
    expect((await planning(db, ids)).status).toBe('done');
    await refusedWithoutACall(ids, 'already_planned');
    expect(await plans(db, ids)).toHaveLength(1);
  });

  test('criterion 8: two runs at once save one plan and the loser gets already_planned', async () => {
    const ids = await seed(db);
    let waiting = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    // Holds each run at its critic until the other is there too, so that both try to save.
    const fake = () =>
      model({
        before: async (agent) => {
          if (agent !== 'critic') return;
          if (++waiting === 2) release();
          await Promise.race([both, new Promise((resolve) => setTimeout(resolve, 4_000))]);
        },
      });
    const results = await Promise.all([planning(db, ids, fake()), planning(db, ids, fake(), { as: db.agent2 })]);
    expect(results.map((r) => r.status).sort()).toEqual(['already_planned', 'done']);
    expect(await plans(db, ids)).toHaveLength(1);
  }, 30_000);
});

test('criterion 11: logs and the returned status hold no brief, plan or provider error text', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  const out = [process.stdout, process.stderr].map((stream) => vi.spyOn(stream, 'write'));
  try {
    const data = brief({ offers: [{ name: 'SENTINELbrief', details: 'x' }] });
    const marked = plan({ summary: 'SENTINELplan' });
    const results = [];
    for (const script of [
      { lead: [marked] },
      { lead: [plan({ summary: 'SENTINELplan', total_ads_cents: 5 })] },
      { lead: [new Error('SENTINELprovider')] },
      { critic: [new Error('SENTINELprovider')] },
      { content: [{ SENTINELoutput: 'SENTINELoutput' }] },
    ] satisfies Script[]) {
      results.push(await planning(db, await seed(db, { brief: data }), model(script)));
    }
    expect(results).toEqual(['done', 'checks_failed', 'model_error', 'model_error', 'bad_output'].map((status) => ({ status })));
    const logged = [...spies, ...out].flatMap((spy) => spy.mock.calls).map((args) => args.map(String).join(' ')).join('\n');
    expect(logged).not.toContain('SENTINEL');
  } finally {
    [...spies, ...out].forEach((spy) => spy.mockRestore());
  }
});
