// P-007 criteria 16 to 19: the critic's objections on the plan page. The plans are made by runPlanning with the fake model.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { page } from './P-003-helpers';
import { model, plan, planning, seed } from './P-006-helpers';
import {
  addPlan, closeEnvironment, decide, decideInDb, environment, generate, objection, objections, planPath, stored,
  whileLocked, type Env, type Planned,
} from './P-007-helpers';

let env: Env;
beforeAll(async () => {
  env = await environment('p007obj');
}, 500_000);
afterAll(async () => {
  await closeEnvironment(env);
}, 60_000);

const readDraft = (n: number) =>
  `The critic read the draft of version ${n}. The plan on this page was written after that, and the critic has not read it. Check each point against the plan.`;
const noneOfVersion = (n: number) => `The critic read version ${n} and raised no objections.`;
const noneOfDraft = (n: number) =>
  `The critic read the draft of version ${n} and raised no objections. The plan on this page was written after that, because the automatic checks found a problem, and the critic has not read it.`;
const UNREADABLE = "The critic's objections could not be read, so there may be some that are not shown here.";

const DRAFT = () => plan({ summary: 'The draft before the fix.' });
const FINAL = () => plan({ summary: 'The plan after the fix.' });
/** A version whose draft got these objections and was rewritten once. */
const revised = (...problems: string[]) => ({
  lead: [DRAFT(), FINAL()],
  critic: [objections(...problems.map((p) => objection(p)))],
});
const withObjection = async (problem = 'SENTINELobjection') => generate(env, await seed(env.db), revised(problem));

const view = async (p: Planned, role: 'approver' | 'viewer' = 'approver') => {
  const got = await page(env.w, planPath(p), role);
  expect(got.status).toBe(200);
  return { ...got, text: got.text.replace(/&#39;|&apos;/g, "'").replace(/’/g, "'") };
};

/** The plan is shown, the objections are said to be unreadable, and nothing claims there were none. */
async function unreadable(p: Planned, hidden = 'SENTINEL', summary = 'The plan after the fix.') {
  const got = await view(p);
  expect(got.text).toContain(UNREADABLE);
  expect(got.text).toContain('You can still decide.');
  expect(got.text).not.toMatch(/raised no objections/i);
  expect(got.text).not.toContain(hidden);
  expect(got.text).toContain(summary);
  expect(got.text).toContain('Approve plan');
}

describe('criterion 16: the objections and which draft they are about', () => {
  test('criterion 16: each is shown with its part of the brief, under the statement about the draft', async () => {
    const parts = [
      ['business', 'Business'], ['goal', 'Goal'], ['audience', 'Audience'], ['offers', 'Offers'], ['budget', 'Budget'],
      ['brand', 'Brand'], ['channels', 'Channels'], ['measurement', 'Measurement'], ['rules', 'Rules'], ['capacity', 'Capacity'],
    ] as const;
    const p = await generate(env, await seed(env.db), {
      lead: [DRAFT(), FINAL()],
      critic: [objections(...parts.map(([key]) => objection(`PROBLEM-${key}.`, key)))],
    });
    for (const role of ['approver', 'viewer'] as const) {
      const { text } = await view(p, role);
      expect(text).toContain(readDraft(1));
      for (const [key, label] of parts) expect(text).toMatch(new RegExp(`PROBLEM-${key}\\.\\s*About: ${label}`));
      expect(text).not.toMatch(/dealt with|resolved|addressed|outstanding|still open|has been fixed|not fixed/i);
    }
  });

  test('criterion 16: they stay after the decision, and do not block approving', async () => {
    const p = await withObjection();
    expect((await decide(env, p.clientId, p.planId, { decision: 'approve' })).status).toBe(200);
    for (const role of ['approver', 'viewer'] as const) {
      const { text } = await view(p, role);
      expect(text).toContain('SENTINELobjection');
      expect(text).toContain(readDraft(1));
    }
  });

  test('criterion 16: version 2, planned after a send back, is named as version 2', async () => {
    const first = await withObjection('SENTINELfirst');
    expect((await decide(env, first.clientId, first.planId, { decision: 'send_back', note: 'Again' })).status).toBe(200);
    const second = await generate(env, first, revised('SENTINELsecond'));
    const { text } = await view(second);
    expect(text).toContain(readDraft(2));
    expect(text).toContain('SENTINELsecond');
    expect(text).not.toContain('SENTINELfirst');
  });

  test('criterion 16: they are found when the plan holds an email address, which the critic was not sent', async () => {
    const draft = plan({ summary: 'Write to sam@bakery.example today.' });
    const final = plan({ summary: 'Now write to kim@bakery.example.' });
    const p = await generate(env, await seed(env.db), { lead: [draft, final], critic: [objections(objection('SENTINELmail'))] });
    expect((await view(p)).text).toContain('SENTINELmail');
  });
});

describe('criterion 17: the critic raised none', () => {
  test('criterion 17: it read the version itself', async () => {
    const p = await generate(env, await seed(env.db));
    for (const role of ['approver', 'viewer'] as const) {
      const { text } = await view(p, role);
      expect(text).toContain(noneOfVersion(1));
      expect(text).not.toContain(UNREADABLE);
    }
  });

  test('criterion 17: it read the version itself, with an email address in the plan', async () => {
    const p = await generate(env, await seed(env.db), { lead: [plan({ summary: 'Write to sam@bakery.example.' })] });
    expect((await view(p)).text).toContain(noneOfVersion(1));
  });

  test('criterion 17: the automatic checks caused a rewrite, so it read the draft', async () => {
    const wrongTotal = plan({ summary: 'A draft with a wrong total.', total_ads_cents: 5 });
    const p = await generate(env, await seed(env.db), { lead: [wrongTotal, FINAL()] });
    const { text } = await view(p);
    expect(text).toContain(noneOfDraft(1));
    expect(text).not.toContain(noneOfVersion(1));
  });
});

describe('criterion 18: the objections cannot be read', () => {
  const runsOf = (p: Planned, agent: string) => `client_id = '${p.clientId}' and agent = '${agent}'`;
  const change = (query: string) => sql(env.w.stack.owner, query);
  const output = (p: Planned, value: string) =>
    change(`update agent_runs set output = '${value}'::jsonb where ${runsOf(p, 'critic')}`);

  test.each([
    ['there is no critic run', (p: Planned) => change(`delete from agent_runs where ${runsOf(p, 'critic')}`)],
    ['the critic run failed', (p: Planned) => change(`update agent_runs set status = 'failed' where ${runsOf(p, 'critic')}`)],
    ['the critic run is still running', (p: Planned) => change(`update agent_runs set status = 'running' where ${runsOf(p, 'critic')}`)],
    ['there is no lead run', (p: Planned) => change(`delete from agent_runs where ${runsOf(p, 'lead-strategist')}`)],
    ['no output was saved', (p: Planned) => change(`update agent_runs set output = null where ${runsOf(p, 'critic')}`)],
    ['the output has no problems', (p: Planned) => output(p, '{}')],
    ['the output is a list', (p: Planned) => output(p, '[]')],
    ['problems is text', (p: Planned) => output(p, '{"problems":"SENTINEL"}')],
    ['a problem is a number', (p: Planned) => output(p, '{"problems":[{"problem":1,"brief_section":"budget"}]}')],
    ['a problem is null', (p: Planned) => output(p, '{"problems":[null]}')],
    ['a problem has no part', (p: Planned) => output(p, '{"problems":[{"problem":"SENTINEL"}]}')],
    ['a part is not one of the brief', (p: Planned) => output(p, '{"problems":[{"problem":"SENTINEL","brief_section":"SENTINEL"}]}')],
  ])('criterion 18: when %s', async (_what, damage) => {
    const p = await withObjection();
    await damage(p);
    await unreadable(p);
  });

  test('criterion 18: when two matching runs disagree, whichever is later', async () => {
    const p = await withObjection();
    await change(`insert into agent_runs (client_id, campaign_id, agent, model, prompt_ref, input, output, status, created_at)
      select client_id, campaign_id, agent, model, prompt_ref, input,
        '{"problems":[{"problem":"SENTINELother","brief_section":"goal"}]}', status, created_at
      from agent_runs where ${runsOf(p, 'critic')}`);
    await unreadable(p);
  });

  test('criterion 18: matching runs that agree are read', async () => {
    const p = await withObjection();
    await change(`insert into agent_runs (client_id, campaign_id, agent, model, prompt_ref, input, output, status, created_at)
      select client_id, campaign_id, agent, model, prompt_ref, input, output, status, created_at
      from agent_runs where client_id = '${p.clientId}' and agent in ('critic', 'lead-strategist')`);
    expect((await view(p)).text).toContain('SENTINELobjection');
  });

  test('criterion 18: when there are objections and no rewrite', async () => {
    const p = await generate(env, await seed(env.db), { lead: [FINAL()] });
    await output(p, '{"problems":[{"problem":"SENTINEL","brief_section":"budget"}]}');
    await unreadable(p);
  });

  test('criterion 18: a viewer is told, without being told they can decide', async () => {
    const p = await withObjection();
    await change(`delete from agent_runs where ${runsOf(p, 'critic')}`);
    const { text } = await view(p, 'viewer');
    expect(text).toContain(UNREADABLE);
    expect(text).not.toContain('You can still decide.');
    expect(text).not.toMatch(/raised no objections/i);
  });

  test('criterion 18: when the query is slow, the page still answers and the decision works', async () => {
    const p = await withObjection();
    await whileLocked(env, 'lock table agent_runs in access exclusive mode', async () => {
      const began = Date.now();
      await unreadable(p);
      expect(Date.now() - began).toBeLessThan(10_000);
      expect((await decide(env, p.clientId, p.planId, { decision: 'approve' })).status).toBe(200);
    });
    expect(await stored(env, p)).toMatchObject({ plan: 'approved', campaign: 'active' });
  }, 60_000);

  test('criterion 18: when the query fails, the page still answers and the decision works', async () => {
    const p = await withObjection();
    await change('revoke select on agent_runs from rmp_web');
    try {
      await unreadable(p);
      expect((await decide(env, p.clientId, p.planId, { decision: 'approve' })).status).toBe(200);
    } finally {
      await change('grant select on agent_runs to rmp_web');
    }
  }, 60_000);
});

describe('criterion 19: objections that are not about this version', () => {
  const savedData = async (p: Planned) =>
    (await env.db.owner.campaign_plans.findUniqueOrThrow({ where: { id: p.planId } })).data;

  test("criterion 19: another campaign's, even with the same plan", async () => {
    const first = await withObjection('SENTINELcampaignA');
    const { brief_id } = await env.db.owner.campaigns.findUniqueOrThrow({ where: { id: first.campaignId } });
    const { id: campaignId } = await env.db.owner.campaigns.create({
      data: { client_id: first.clientId, brief_id, name: 'Autumn' },
    });
    const copy = await addPlan(env, { clientId: first.clientId, campaignId }, await savedData(first));
    await unreadable(copy);
    const own = await addPlan(env, { clientId: first.clientId, campaignId }, DRAFT(), 2);
    expect((await view(own)).text).not.toContain('SENTINEL');

    const { id: third } = await env.db.owner.campaigns.create({ data: { client_id: first.clientId, brief_id, name: 'Winter' } });
    const made = await generate(env, { clientId: first.clientId, campaignId: third }, revised('SENTINELcampaignC'));
    for (const [p, mine, theirs] of [[made, 'SENTINELcampaignC', 'SENTINELcampaignA'], [first, 'SENTINELcampaignA', 'SENTINELcampaignC']] as const) {
      const { text } = await view(p);
      expect(text).toContain(mine);
      expect(text).not.toContain(theirs);
    }
  });

  test("criterion 19: an earlier version's, when both versions had the same draft and plan", async () => {
    const first = await withObjection('SENTINELversion1');
    await decideInDb(env, first.planId, 'rejected', 'Again');
    const second = await generate(env, first, revised('SENTINELversion2'));
    const { text } = await view(second);
    expect(text).toContain('SENTINELversion2');
    expect(text).not.toContain('SENTINELversion1');
  });

  test("criterion 19: an earlier version's, when the newest has no runs of its own", async () => {
    const first = await withObjection('SENTINELversion1');
    await decideInDb(env, first.planId, 'rejected', 'Again');
    const second = await addPlan(env, first, await savedData(first), 2);
    await unreadable(second);
  });

  test.each([
    ['another draft', plan({ summary: 'A draft that was never saved.' })],
    ['the same draft', DRAFT()],
  ])('criterion 19: from a planning run that saved no plan, with %s', async (_what, draft) => {
    const ids = await seed(env.db);
    const stillWrong = plan({ summary: 'Still wrong.', total_ads_cents: 5 });
    const failed = model({ lead: [draft, stillWrong], critic: [objections(objection('SENTINELorphan'))] });
    expect(await planning(env.db, ids, failed)).toEqual({ status: 'checks_failed' });
    const p = await generate(env, ids, revised('REALobjection'));
    const { text } = await view(p);
    expect(text).not.toContain('SENTINELorphan');
    expect(text).toContain('The plan after the fix.');
    // Two critic readings of one draft that disagree cannot be told apart, so then neither is shown.
    if (_what === 'another draft') expect(text).toContain('REALobjection');
  });
});
