// P-006 criteria 1, 2, 3, 5, 9 and 10: the flow from a confirmed brief to a saved plan.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ROOT } from './P-001-helpers';
import {
  adsBrief, adsPlan, brief, channelsIn, database, model, oldPlan, plan, planning, plans, problemsTold, runs, seed,
  strings, type Agent, type Db, type Seed,
} from './P-006-helpers';

let db: Db;
beforeAll(async () => {
  db = await database('p006f');
}, 120_000);
afterAll(async () => {
  await db?.drop();
}, 60_000);

const ALL = ['facebook', 'instagram', 'blog', 'email', 'meta_ads'];
const LIMIT = { daily: 10_000, monthly: 100_000 };

/** Row counts and contents of every table. */
async function snapshot() {
  const tables = await db.owner.$queryRawUnsafe<{ name: string }[]>(
    "select table_name::text as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  const out: Record<string, string> = {};
  for (const { name } of tables) {
    const [row] = await db.owner.$queryRawUnsafe<{ hash: string }[]>(
      `select count(*)::text || ':' || md5(coalesce(string_agg(t::text, ',' order by t::text), '')) as hash from "${name}" t`,
    );
    out[name] = row!.hash;
  }
  return out;
}

describe('criterion 1: one proposed plan', () => {
  test('criterion 1: done, with one proposed row that matches the plan schema', async () => {
    const ids = await seed(db);
    expect(await planning(db, ids)).toEqual({ status: 'done' });

    const saved = await plans(db, ids);
    expect(saved).toMatchObject([{ status: 'proposed', version: 1, client_id: ids.clientId }]);
    const ajv = new Ajv2020({ strict: false });
    addFormats.default(ajv);
    const validate = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'schemas/campaign-plan.schema.json'), 'utf8')));
    expect(validate(saved[0]!.data), JSON.stringify(validate.errors)).toBe(true);
    expect(saved[0]!.data).toEqual(plan());
  });

  test('criterion 1: only campaign_plans and agent_runs change, and every call has a row with the campaign id', async () => {
    const ids = await seed(db);
    const before = await snapshot();
    const fake = model();
    expect((await planning(db, ids, fake)).status).toBe('done');
    const after = await snapshot();
    const changed = Object.keys(after).filter((name) => after[name] !== before[name]);
    expect(changed.sort()).toEqual(['agent_runs', 'campaign_plans']);

    const rows = await runs(db, ids);
    expect(rows).toHaveLength(fake.calls.length);
    expect(rows.every((r) => r.campaign_id === ids.campaignId && r.status === 'done')).toBe(true);
    expect(rows.map((r) => r.agent).sort()).toEqual(['content-strategist', 'critic', 'lead-strategist']);
  });
});

describe('criterion 2: who is called', () => {
  const agentsFor = async (available: string[]) => {
    const ids = await seed(db, {
      brief: brief({ channels: { available }, measurement: { conversion_tracking_checked: true } }),
      limit: LIMIT,
    });
    const fake = model();
    await planning(db, ids, fake);
    return fake;
  };

  test.each<[string[], Agent[]]>([
    [['facebook'], ['content']],
    [['instagram'], ['content']],
    [['blog'], ['content']],
    [['email'], ['email']],
    [['meta_ads'], ['ads']],
    [['blog', 'email'], ['content', 'email']],
    [ALL, ['content', 'email', 'ads']],
  ])('criterion 2: channels %j call %j, then the lead, then the critic', async (available, strategists) => {
    const fake = await agentsFor(available);
    const order = fake.agents();
    expect(order.slice(0, strategists.length).sort()).toEqual([...strategists].sort());
    expect(order.slice(strategists.length, strategists.length + 2)).toEqual(['lead', 'critic']);
  });

  test('criterion 2: each strategist schema offers only its own allowed channels', async () => {
    const fake = await agentsFor(['facebook', 'blog', 'email', 'meta_ads']);
    expect(channelsIn(fake.of('content')[0]!.schema)).toEqual(['blog', 'facebook']);
    expect(channelsIn(fake.of('email')[0]!.schema)).toEqual(['email']);
    expect(channelsIn(fake.of('ads')[0]!.schema)).toEqual(['meta_ads']);
    for (const call of fake.calls) {
      expect(call.input).toHaveProperty('brief');
      expect(call.input).toHaveProperty('limits');
    }
  });

  test('criterion 2: the strategists are all started before any of them answers', async () => {
    const ids = await seed(db, { brief: adsBrief({ channels: { available: ['blog', 'email', 'meta_ads'] } }), limit: LIMIT });
    let started = 0;
    let release!: () => void;
    const all = new Promise<void>((resolve) => (release = resolve));
    let together = true;
    const fake = model({
      lead: [adsPlan(10_000, { channels_left_out: [] })],
      before: async (agent) => {
        if (agent === 'lead' || agent === 'critic') return;
        if (++started === 3) release();
        await Promise.race([
          all,
          new Promise<void>((resolve) => setTimeout(() => ((together = false), resolve()), 3_000)),
        ]);
      },
    });
    await planning(db, ids, fake);
    expect(started).toBe(3);
    expect(together).toBe(true);
  }, 30_000);

  test('criterion 2: the lead gets every proposal and the critic gets the plan', async () => {
    const ids = await seed(db, { brief: adsBrief({ channels: { available: ['blog', 'email', 'meta_ads'] } }), limit: LIMIT });
    const sent = plan({
      summary: 'PLANMARK',
      channels: [{ channel: 'blog', role: 'Search', ads_cents: 0, metric: 'Visits' }],
      channels_left_out: [{ channel: 'email', why: 'No list' }, { channel: 'meta_ads', why: 'Not yet' }],
      calendar: [{ ...plan().calendar[1] }],
    });
    const fake = model({ lead: [sent] });
    expect((await planning(db, ids, fake)).status).toBe('done');
    const lead = strings(fake.of('lead')[0]!.input);
    expect(lead).toEqual(expect.arrayContaining(['WHY-content', 'WHY-email', 'WHY-ads']));
    expect(strings(fake.of('critic')[0]!.input)).toContain('PLANMARK');
  });
});

describe('criterion 3: when meta_ads is allowed', () => {
  /** Whether some text about meta_ads is given, as a key's value, next to a `channel`, or in a sentence. */
  const reason = (value: unknown): boolean => {
    if (typeof value === 'string') return value.includes('meta_ads') && value.length > 'meta_ads'.length + 5;
    if (!value || typeof value !== 'object') return false;
    const node = value as Record<string, unknown>;
    if (typeof node.meta_ads === 'string' && node.meta_ads.length > 3) return true;
    if (node.channel === 'meta_ads' && Object.entries(node).some(([k, v]) => k !== 'channel' && typeof v === 'string' && v)) {
      return true;
    }
    return Object.values(node).some(reason);
  };

  test('criterion 3: with tracking, a budget and a meta limit, ads are planned', async () => {
    const ids = await seed(db, { brief: adsBrief(), limit: LIMIT });
    const fake = model({ lead: [adsPlan(20_000)] });
    expect((await planning(db, ids, fake)).status).toBe('done');
    expect(fake.of('ads')).toHaveLength(1);
  });

  test.each<[string, Seed]>([
    ['tracking is not checked', { brief: adsBrief({ measurement: { conversion_tracking_checked: false } }), limit: LIMIT }],
    ['the ads budget is 0', { brief: adsBrief({ budget: { monthly_ads_cents: 0 } }), limit: LIMIT }],
    ['there is no spending limit', { brief: adsBrief() }],
    ['the limit is for another platform', { brief: adsBrief(), limit: { ...LIMIT, platform: 'google' } }],
    ['the daily limit is 0', { brief: adsBrief(), limit: { daily: 0, monthly: 100_000 } }],
    ['the monthly limit is 0', { brief: adsBrief(), limit: { daily: 10_000, monthly: 0 } }],
  ])('criterion 3: when %s, the ads strategist is not called, the lead is told, and ads cannot be saved', async (_why, options) => {
    const ids = await seed(db, options);
    const fake = model({ lead: [adsPlan(100)] });
    expect((await planning(db, ids, fake)).status).toBe('checks_failed');
    expect(fake.of('ads')).toHaveLength(0);
    expect(reason(fake.of('lead')[0]!.input.limits), JSON.stringify(fake.of('lead')[0]!.input.limits)).toBe(true);
    expect(await plans(db, ids)).toEqual([]);
  });
});

describe('criterion 5: one round of fixes', () => {
  const problem = { problems: [{ problem: 'CRITICMARK: the voice is cold', brief_section: 'brand' }] };

  test('criterion 5: with no problems the lead is called once', async () => {
    const fake = model();
    expect((await planning(db, await seed(db), fake)).status).toBe('done');
    expect(fake.of('lead')).toHaveLength(1);
    expect(fake.of('critic')).toHaveLength(1);
  });

  test('criterion 5: critic problems go back to the lead once, and its new plan is saved', async () => {
    const ids = await seed(db);
    const fixed = plan({ summary: 'FIXED' });
    const fake = model({ lead: [plan({ summary: 'FIRSTDRAFT' }), fixed], critic: [problem] });
    expect((await planning(db, ids, fake)).status).toBe('done');
    expect(fake.of('lead')).toHaveLength(2);
    expect(fake.of('critic')).toHaveLength(1);
    const second = JSON.stringify(fake.of('lead')[1]!.input);
    expect(second).toContain('CRITICMARK');
    expect(second).toContain('FIRSTDRAFT');
    expect((await plans(db, ids)).map((p) => p.data)).toEqual([fixed]);
  });

  test('criterion 5: check problems and critic problems are sent together, and a fixed plan is saved', async () => {
    const ids = await seed(db);
    const broken = plan({ evidence: [{ claim: 'BADCLAIM', basis: 'source', url: 'https://x.test' }] });
    const fake = model({ lead: [broken, plan()], critic: [problem] });
    expect((await planning(db, ids, fake)).status).toBe('done');
    expect(fake.of('lead')).toHaveLength(2);
    expect(fake.of('critic')).toHaveLength(1);
    const told = problemsTold(fake, broken);
    expect(told).toContain('CRITICMARK');
    expect(told).toMatch(/BADCLAIM|source|evidence/i);
    expect((await plans(db, ids)).map((p) => p.data)).toEqual([plan()]);
  });

  test('criterion 5: a fix that breaks the checks ends as checks_failed and saves nothing', async () => {
    const ids = await seed(db);
    const fake = model({ lead: [plan(), plan({ total_ads_cents: 5 })], critic: [problem] });
    expect(await planning(db, ids, fake)).toEqual({ status: 'checks_failed' });
    expect(fake.of('lead')).toHaveLength(2);
    expect(fake.of('critic')).toHaveLength(1);
    expect(await plans(db, ids)).toEqual([]);
  });
});

test('criterion 9: after a rejection the next version is saved and the lead sees the old plan and note', async () => {
  const ids = await seed(db);
  await oldPlan(db, ids, 'rejected', plan({ summary: 'OLDPLAN' }), 'NOTEMARK too salesy');
  const fake = model();
  expect((await planning(db, ids, fake)).status).toBe('done');
  const lead = JSON.stringify(fake.of('lead')[0]!.input);
  expect(lead).toContain('OLDPLAN');
  expect(lead).toContain('NOTEMARK');
  expect((await plans(db, ids)).map((p) => [p.version, p.status])).toEqual([[1, 'rejected'], [2, 'proposed']]);
});

describe('criterion 10: what reaches the model', () => {
  const everything = async (ids: { clientId: string; campaignId: string }, fake: ReturnType<typeof model>) =>
    JSON.stringify([fake.calls.map((c) => [c.system, c.text]), (await runs(db, ids)).map((r) => r.input)]);

  test("criterion 10: the campaign's brief is used, not a newer one", async () => {
    const ids = await seed(db, { brief: brief({ offers: [{ name: 'CAMPAIGNBRIEF', details: 'x' }] }) });
    await db.owner.client_briefs.create({
      data: {
        client_id: ids.clientId,
        version: 2,
        data: brief({ offers: [{ name: 'NEWERBRIEF', details: 'x' }], channels: { available: ['email'] } }),
        confirmed_by: db.approver,
        confirmed_at: new Date(),
      },
    });
    const fake = model();
    expect((await planning(db, ids, fake)).status).toBe('done');
    expect(fake.of('content')).toHaveLength(1);
    expect(fake.of('email')).toHaveLength(0);
    for (const call of fake.calls) expect(call.text).toContain('CAMPAIGNBRIEF');
    expect(await everything(ids, fake)).not.toContain('NEWERBRIEF');
  });

  test("criterion 10: no input holds another client's data", async () => {
    const other = await seed(db, {
      brief: adsBrief({ offers: [{ name: 'OTHERCLIENT', details: 'x' }] }),
      limit: { daily: 777_111, monthly: 888_222 },
    });
    await oldPlan(db, other, 'rejected', plan({ summary: 'OTHERCLIENT plan' }), 'OTHERCLIENT note');
    await db.owner.client_assets.create({ data: { client_id: other.clientId, kind: 'past_post', title: 't', body: 'OTHERCLIENT' } });
    const ids = await seed(db, { brief: adsBrief(), limit: LIMIT });
    const fake = model({ lead: [adsPlan(20_000)] });
    expect((await planning(db, ids, fake)).status).toBe('done');
    expect(await everything(ids, fake)).not.toMatch(/OTHERCLIENT|777111|888222/);
  });

  test('criterion 10: email addresses in the brief, note and old plan become [email]', async () => {
    const ids = await seed(db, { brief: brief({ audience: [{ who: 'Ask jane.doe+x@brief-mail.test', problem: 'p' }] }) });
    await oldPlan(db, ids, 'rejected', plan({ summary: 'Write to old@plan-mail.test' }), 'Call Bo@Note-Mail.TEST');
    const fake = model();
    expect((await planning(db, ids, fake)).status).toBe('done');
    const sent = await everything(ids, fake);
    expect(sent).not.toMatch(/[a-z0-9]@(brief|plan|note)-mail/i);
    const lead = JSON.stringify(fake.of('lead')[0]!.input);
    expect(lead).toContain('Ask [email]');
    expect(lead).toContain('Write to [email]');
    expect(lead).toContain('Call [email]');
  });
});
