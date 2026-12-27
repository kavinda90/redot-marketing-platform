// P-003 criteria 1-4, 7 and 12: what a submission saves, over HTTP against the built app and a real database.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { psql } from './P-002-helpers';
import { addPerson } from './P-033-helpers';
import {
  closeWorld, create, fullBrief, minimal, post, saved, schemaErrors, submission, theBrief, totals, world, type World,
} from './P-003-helpers';

let w: World;
beforeAll(async () => {
  w = await world('save');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

describe('criterion 1: one submission', () => {
  test.each(['approver', 'owner'] as const)('criterion 1: an %s gets one client, one unconfirmed brief and a row per past post', async (role) => {
    const posts = ['First post\nwith two lines', 'Second post', 'Third post'];
    const body = submission({ pastPosts: posts });
    const got = await create(w, body, { as: role });
    expect(got.clients).toHaveLength(1);
    expect(got.clients[0]).toMatchObject({ name: body.name, timezone: 'America/Vancouver', currency: 'CAD', status: 'onboarding' });
    expect(got.clients[0]!.created_by).toBe(w.staff[role].person.id);
    expect(got.briefs).toHaveLength(1);
    expect(got.briefs[0]).toMatchObject({ version: 1, confirmed_by: null, confirmed_at: null });
    expect(got.assets.map((a) => a.kind)).toEqual(['past_post', 'past_post', 'past_post']);
    expect(got.assets.map((a) => a.body).sort()).toEqual([...posts].sort());
  });

  test('criterion 1: a submission sets no spending limit', async () => {
    const got = await create(w);
    expect(await sql(w.stack.owner, `select count(*) from spend_limits where client_id = '${got.id}'`)).toBe('0');
  });
});

describe('criterion 2: blanks', () => {
  test('criterion 2: name, website, timezone and currency alone are enough', async () => {
    const got = await create(w, minimal());
    expect(got.briefs[0]!.data.business).toEqual({ website: 'https://small.example' });
    expect(got.briefs[0]!.data.budget).toEqual({ currency: 'CAD' });
    expect(got.assets).toEqual([]);
  });

  test('criterion 2: blank answers are left out, never saved as empty text, false or 0', async () => {
    const body = minimal({
      brief: {
        business: { website: 'https://small.example', what_they_sell: '', industry: '   \n ', markets: [], competitors: ['', '  '] },
        goal: { outcome: '', metric: '', current_value: null, target_value: null, deadline: '', value_per_result_cents: null },
        audience: [{ who: '', problem: '  ', objections: [] }],
        offers: [{ name: '', details: '', valid_until: null }, { name: '', details: '' }],
        budget: { currency: 'CAD' },
        brand: { voice: '', avoid: [] },
        channels: { available: [], past_results: '', email_list_size: null },
        measurement: { notes: '' },
        rules: { banned_claims: [''], industry_rules: [] },
        capacity: { client_can_supply: [] },
      },
      pastPosts: ['', '  \n '],
    });
    const got = await create(w, body);
    expect(got.assets).toEqual([]);
    const { sources, ...data } = got.briefs[0]!.data;
    const leaves: unknown[] = [];
    const walk = (v: unknown) => (v && typeof v === 'object' ? Object.values(v).forEach(walk) : leaves.push(v));
    walk(data);
    expect(leaves.sort()).toEqual(['CAD', 'https://small.example']);
    expect(Object.keys(sources ?? {}).sort()).toEqual(['budget.currency', 'business.website']);
  });

  test('criterion 2: a real "no" and a real 0 are kept', async () => {
    const brief = fullBrief();
    brief.budget.monthly_ads_cents = 0;
    brief.goal.current_value = 0;
    const data = await theBrief(w, submission({ brief }));
    expect(data.budget.monthly_ads_cents).toBe(0);
    expect(data.goal.current_value).toBe(0);
    expect(data.measurement.conversion_tracking_checked).toBe(false);
    expect(data.rules.regulated_industry).toBe(false);
  });
});

describe('criterion 3: schema', () => {
  test('criterion 3: with every required answer the saved brief passes the schema in full', async () => {
    expect(schemaErrors(await theBrief(w, submission()))).toEqual([]);
  });

  test.each([
    ['the minimum', minimal().brief],
    ['half of an offer', { ...minimal().brief, offers: [{ name: 'Box' }] }],
    ['regulated with no industry rules', { ...fullBrief(), rules: { banned_claims: ['x'], regulated_industry: true } }],
  ])('criterion 3: %s has no schema error except missing required answers', async (_what, brief) => {
    const errors = schemaErrors(await theBrief(w, submission({ brief })));
    expect(errors.filter((e) => !['required', 'if'].includes(e.keyword))).toEqual([]);
  });
});

describe('criterion 4: sources', () => {
  test('criterion 4: every filled-in answer is marked staff, keyed by its path', async () => {
    const data = await theBrief(w, submission());
    const { sources, ...answers } = data;
    const paths: string[] = [];
    const walk = (value: unknown, path: string) => {
      // A list of texts is one answer.
      if (value && typeof value === 'object' && !(Array.isArray(value) && value.every((v) => typeof v !== 'object'))) {
        for (const [key, child] of Object.entries(value)) walk(child, path ? `${path}.${key}` : key);
      } else paths.push(path);
    };
    walk(answers, '');
    expect(Object.keys(sources).sort()).toEqual(paths.sort());
    expect(new Set(Object.values(sources))).toEqual(new Set(['staff']));
  });

  test.each([
    ['inside the brief', (b: any) => (b.brief.sources = { 'business.website': 'website' })],
    ['beside the brief', (b: any) => (b.sources = { 'business.website': 'client' })],
    ['as an empty object', (b: any) => (b.brief.sources = {})],
  ])('criterion 4: a request with its own sources %s is refused', async (_what, edit) => {
    const before = await totals(w);
    const body = submission();
    edit(body);
    const reply = await post(w, body);
    expect(reply.status, reply.text).toBe(400);
    expect(await totals(w)).toBe(before);
  });
});

describe('criterion 7: the same submission twice', () => {
  test('criterion 7: sent again with other content, the first is kept and the reply says so', async () => {
    const first = submission({ pastPosts: ['one'] });
    await create(w, first);
    const stored = await saved(w, first.submissionId);
    const before = await totals(w);
    for (const again of [first, submission({ submissionId: first.submissionId, name: 'Changed', pastPosts: ['two', 'three'] })]) {
      const reply = await post(w, again);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ id: first.submissionId, alreadySaved: true });
    }
    expect(await totals(w)).toBe(before);
    expect(await saved(w, first.submissionId)).toEqual(stored);
  });

  test('criterion 7: sent many times at once, one client is created', async () => {
    for (let round = 0; round < 3; round += 1) {
      const body = submission({ pastPosts: ['one', 'two'] });
      const replies = await Promise.all(Array.from({ length: 6 }, () => post(w, body)));
      expect(replies.map((r) => r.status).sort(), replies.map((r) => r.text).join()).toEqual([200, 200, 200, 200, 200, 201]);
      for (const reply of replies) expect(reply.json.id).toBe(body.submissionId);
      const got = await saved(w, body.submissionId);
      expect([got.clients.length, got.briefs.length, got.assets.length]).toEqual([1, 1, 2]);
      expect(got.audit.filter((a) => a.event === 'client.submitted')).toHaveLength(1);
    }
  }, 60_000);

  test('criterion 7: two clients may share a name', async () => {
    await create(w, submission({ name: 'Twin Bakery' }));
    await create(w, submission({ name: 'Twin Bakery' }));
  });
});

describe('criterion 12: audit', () => {
  test('criterion 12: one client.submitted row with ids only', async () => {
    const body = submission({ name: 'SENTINELname', brief: fullBrief('SENTINELanswer'), pastPosts: ['SENTINELpost'] });
    const got = await create(w, body, { as: 'owner' });
    const audit = got.audit.filter((a) => a.event === 'client.submitted');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.client_id).toBe(got.id);
    expect(JSON.stringify(audit[0])).toContain(w.staff.owner.person.id);
    expect(JSON.stringify(got.audit)).not.toMatch(/SENTINEL|bakery|Vancouver|Sourdough|Local families/i);
  });

  const insert = (createdBy: string, id = randomUUID()) =>
    `insert into clients (id, name, timezone, currency, created_by) values ('${id}', 'Direct', 'UTC', 'CAD', ${createdBy})`;

  test('criterion 12: the database refuses a submitter who is not an active owner or approver', async () => {
    const inactive = await addPerson(w.stack.owner, 'owner', { active: false });
    const before = await totals(w);
    for (const who of [w.staff.viewer.person.id, inactive.id]) {
      const result = await psql(w.stack.urls.web, [insert(`'${who}'`)]);
      expect(result.code, result.output).not.toBe(0);
      expect(result.output).toMatch(/ERROR/);
      expect(result.output).not.toMatch(/column .* does not exist/);
    }
    expect(await totals(w)).toBe(before);
  });

  test('criterion 12: the web login inserting for an approver writes the audit row itself', async () => {
    const id = randomUUID();
    const result = await psql(w.stack.urls.web, [insert(`'${w.staff.approver.person.id}'`, id)]);
    expect(result.code, result.output).toBe(0);
    expect((await saved(w, id)).audit.map((a) => a.event)).toEqual(['client.submitted']);
  });

  test('criterion 12: the web login cannot write audit rows directly', async () => {
    const result = await psql(w.stack.urls.web, [`insert into audit_log (event) values ('client.submitted')`]);
    expect(result.output).toMatch(/permission denied/);
  });
});
