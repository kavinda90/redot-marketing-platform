// P-007 criteria 4 to 9 and 11 to 14: the decision route of the built app, and what the database holds afterwards.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { page } from './P-003-helpers';
import { signedIn } from './P-033-helpers';
import { plan, seed } from './P-006-helpers';
import {
  UNTOUCHED, addPlan, closeEnvironment, decide, decideInDb, environment, generate, objection, objections, planPath,
  planned, stored, whileLocked, type Env, type Planned,
} from './P-007-helpers';

let env: Env;
beforeAll(async () => {
  env = await environment('p007api');
}, 500_000);
afterAll(async () => {
  await closeEnvironment(env);
}, 60_000);

const CHOICES = [
  ['approve', undefined, 'approved', 'active', /approved/i, 'plan.approved'],
  ['send_back', 'Spend less on ads', 'rejected', 'planning', /sent.?back/i, 'plan.rejected'],
  ['reject', 'Not this year', 'rejected', 'done', /rejected/i, 'plan.rejected'],
  ['reject', undefined, 'rejected', 'done', /rejected/i, 'plan.rejected'],
] as const;

const body = (decision: string, note?: string) => (note === undefined ? { decision } : { decision, note });
const post = (p: Planned, sent: unknown, options = {}) => decide(env, p.clientId, p.planId, sent, options);
const ok = async (p: Planned, sent: unknown, options = {}) => {
  const reply = await post(p, sent, options);
  expect(reply.status, reply.text).toBe(200);
  return reply;
};

describe('criterion 4: each decision changes the plan and the campaign', () => {
  test.each(CHOICES)('criterion 4: %s (note: %s) saves both, the person and one audit row', async (decision, note, status, campaign, state, event) => {
    const p = await planned(env);
    const before = Date.now();
    const reply = await ok(p, body(decision, note), { as: 'owner' });
    expect(reply.json.state).toMatch(state);
    expect(reply.json.alreadySaved).toBeUndefined();
    const got = await stored(env, p);
    expect(got).toMatchObject({ plan: status, campaign, by: env.w.staff.owner.person.id, note: note ?? null, audit: [event] });
    expect(got.at!.getTime()).toBeGreaterThan(before - 5_000);
  });

  test.each(['campaigns', 'campaign_plans'])('criterion 4: when the change to %s fails, neither is changed and nothing is audited', async (table) => {
    const p = await planned(env);
    const name = `p007_fail_${table}`;
    await sql(env.w.stack.owner, `create function ${name}() returns trigger language plpgsql as $$ begin raise exception 'SENTINELdb'; end $$;
      create trigger ${name} after update on ${table} for each row execute function ${name}()`);
    try {
      for (const decision of ['approve', 'reject']) {
        const reply = await post(p, { decision });
        expect(reply.status, reply.text).toBe(503);
        expect(reply.json.message).toMatch(/may not have been saved/i);
        expect(reply.text).not.toContain('SENTINELdb');
        expect(await stored(env, p)).toEqual(UNTOUCHED);
      }
    } finally {
      await sql(env.w.stack.owner, `drop trigger ${name} on ${table}; drop function ${name}()`);
    }
    await ok(p, { decision: 'approve' });
  });
});

describe('criterion 5: bad requests get 400 and change nothing', () => {
  const BAD: [string, unknown][] = [
    ['an unknown decision', { decision: 'publish' }],
    ['a state instead of a decision', { decision: 'approved' }],
    ['no decision', {}],
    ['a decision that is not text', { decision: ['approve'] }],
    ['a body that is null', 'null'],
    ['a body that is a list', '[{"decision":"approve"}]'],
    ['a body that is not JSON', '{"decision":'],
    ['an empty body', ''],
    ['an unknown field', { decision: 'approve', extra: 1 }],
    ['decided_by from the request', { decision: 'approve', decided_by: randomUUID() }],
    ['status from the request', { decision: 'send_back', note: 'x', status: 'approved' }],
    ['a send back with no note', { decision: 'send_back' }],
    ['a send back with a null note', { decision: 'send_back', note: null }],
    ['a send back with an empty note', { decision: 'send_back', note: '' }],
    ['a send back with a blank note', { decision: 'send_back', note: ' \n\t ' }],
    ['a note with an approval', { decision: 'approve', note: 'Looks good' }],
    ['a note that is a number', { decision: 'send_back', note: 5 }],
    ['a note that is a list', { decision: 'reject', note: ['no'] }],
    ['a note that is an object', { decision: 'reject', note: { text: 'no' } }],
    ['a note over 5,000 characters', { decision: 'send_back', note: 'x'.repeat(5001) }],
    ['a huge note', { decision: 'reject', note: 'x'.repeat(900_000) }],
    ['a note with a NUL', '{"decision":"send_back","note":"a\\u0000b"}'],
    ['a note with half a surrogate pair', '{"decision":"reject","note":"a\\ud800b"}'],
  ];

  test.each(BAD)('criterion 5: %s', async (_what, sent) => {
    const p = await planned(env);
    const reply = await post(p, sent);
    expect(reply.status, reply.text).toBe(400);
    expect(reply.json.message).toBeTruthy();
    expect(await stored(env, p)).toEqual(UNTOUCHED);
  });

  test('criterion 5: a note of exactly 5,000 characters is accepted and saved whole', async () => {
    const p = await planned(env);
    await ok(p, { decision: 'send_back', note: 'n'.repeat(5000) });
    expect((await stored(env, p)).note).toBe('n'.repeat(5000));
  });
});

describe('criterion 6: of two different decisions, one wins', () => {
  const PAIRS: [string, object, object, keyof Env['w']['staff'], keyof Env['w']['staff']][] = [
    ['approve then reject', { decision: 'approve' }, { decision: 'reject' }, 'approver', 'approver'],
    ['approve then send back', { decision: 'approve' }, { decision: 'send_back', note: 'n' }, 'approver', 'approver'],
    ['send back then reject with the same note', { decision: 'send_back', note: 'n' }, { decision: 'reject', note: 'n' }, 'approver', 'approver'],
    ['reject then send back with the same note', { decision: 'reject', note: 'n' }, { decision: 'send_back', note: 'n' }, 'approver', 'approver'],
    ['the same send back with another note', { decision: 'send_back', note: 'n' }, { decision: 'send_back', note: 'm' }, 'approver', 'approver'],
    ['a rejection, then the same one without its note', { decision: 'reject', note: 'n' }, { decision: 'reject' }, 'approver', 'approver'],
    ['the same approval by another person', { decision: 'approve' }, { decision: 'approve' }, 'approver', 'owner'],
    ['the same send back by another person', { decision: 'send_back', note: 'n' }, { decision: 'send_back', note: 'n' }, 'owner', 'approver'],
  ];

  test.each(PAIRS)('criterion 6: %s gets 409 and changes nothing', async (_what, first, second, one, two) => {
    const p = await planned(env);
    await ok(p, first, { as: one });
    const after = await stored(env, p);
    const reply = await post(p, second, { as: two });
    expect(reply.status, reply.text).toBe(409);
    expect(reply.json.message).toMatch(/reload/i);
    expect(await stored(env, p)).toEqual(after);
  });

  test('criterion 6: sent at once, one gets 200 and the other 409, and the database matches the winner', async () => {
    const sent = [{ decision: 'approve' }, { decision: 'reject' }];
    for (let round = 0; round < 6; round += 1) {
      const p = await planned(env);
      const replies = await Promise.all([post(p, sent[0], { as: 'approver' }), post(p, sent[1], { as: 'owner' })]);
      expect(replies.map((r) => r.status).sort(), replies.map((r) => r.text).join()).toEqual([200, 409]);
      const approved = replies[0]!.status === 200;
      expect(await stored(env, p)).toMatchObject(
        approved
          ? { plan: 'approved', campaign: 'active', by: env.w.staff.approver.person.id, audit: ['plan.approved'] }
          : { plan: 'rejected', campaign: 'done', by: env.w.staff.owner.person.id, audit: ['plan.rejected'] },
      );
    }
  }, 60_000);
});

describe('criterion 7: the same decision sent again', () => {
  test.each(CHOICES)('criterion 7: %s (note: %s) again is 200 alreadySaved with no new audit row', async (decision, note, _status, _campaign, state) => {
    const p = await planned(env);
    await ok(p, body(decision, note));
    const after = await stored(env, p);
    const again = await ok(p, body(decision, note));
    expect(again.json.alreadySaved).toBe(true);
    expect(again.json.state).toMatch(state);
    expect(await stored(env, p)).toEqual(after);
  });

  test('criterion 7: twice at once, both are 200, one says alreadySaved, and there is one audit row', async () => {
    for (let round = 0; round < 6; round += 1) {
      const p = await planned(env);
      const sent = { decision: 'send_back', note: 'twice' };
      const replies = await Promise.all([post(p, sent), post(p, sent)]);
      expect(replies.map((r) => r.status), replies.map((r) => r.text).join()).toEqual([200, 200]);
      expect(replies.filter((r) => r.json.alreadySaved === true)).toHaveLength(1);
      expect((await stored(env, p)).audit).toEqual(['plan.rejected']);
    }
  }, 60_000);

  test('criterion 7: a send back repeated after the next version exists is still 200 and leaves that version alone', async () => {
    const p = await planned(env);
    await ok(p, { decision: 'send_back', note: 'again' });
    const next = await generate(env, p);
    const again = await ok(p, { decision: 'send_back', note: 'again' });
    expect(again.json.alreadySaved).toBe(true);
    expect(again.json.state).toMatch(/sent.?back/i);
    expect(await stored(env, next)).toEqual(UNTOUCHED);
  });
});

describe('criterion 8: only the newest version of a campaign in planning can be decided', () => {
  test('criterion 8: an older proposed version gets 409 and nothing changes', async () => {
    const old = await planned(env);
    const newer = await addPlan(env, old, plan({ summary: 'Newer' }), 2);
    for (const sent of [{ decision: 'approve' }, { decision: 'reject' }, { decision: 'send_back', note: 'n' }]) {
      const reply = await post(old, sent);
      expect(reply.status, reply.text).toBe(409);
    }
    expect(await stored(env, old)).toEqual(UNTOUCHED);
    expect(await stored(env, newer)).toEqual(UNTOUCHED);
  });

  test.each(['active', 'paused', 'done'] as const)('criterion 8: a proposed plan of a %s campaign gets 409', async (status) => {
    const p = await planned(env, plan(), { status });
    for (const sent of [{ decision: 'approve' }, { decision: 'reject' }, { decision: 'send_back', note: 'n' }]) {
      const reply = await post(p, sent);
      expect(reply.status, reply.text).toBe(409);
    }
    expect(await stored(env, p)).toEqual({ ...UNTOUCHED, campaign: status });
  });
});

describe('criterion 9: a saved plan that breaks its schema', () => {
  const BROKEN: [string, unknown][] = [
    ['an empty object', {}],
    ['a missing field', (() => { const data = plan(); delete data.risks; return data; })()],
    ['an extra field', plan({ surprise: true })],
    ['a date that is not one', plan({ starts_on: 'soon' })],
    ['a list', []],
    ['text', 'a plan'],
  ];

  test.each(BROKEN)('criterion 9: with %s it cannot be approved, and can be sent back', async (_what, data) => {
    const p = await planned(env, data);
    const reply = await post(p, { decision: 'approve' });
    expect(reply.status, reply.text).toBe(409);
    expect(await stored(env, p)).toEqual(UNTOUCHED);
    await ok(p, { decision: 'send_back', note: 'Damaged' });
    expect(await stored(env, p)).toMatchObject({ plan: 'rejected', campaign: 'planning' });
  });

  test('criterion 9: it can be rejected', async () => {
    const p = await planned(env, {});
    await ok(p, { decision: 'reject' });
    expect(await stored(env, p)).toMatchObject({ plan: 'rejected', campaign: 'done' });
  });
});

describe('criterion 11: who may decide, and from where', () => {
  const REFUSED: [string, object, number][] = [
    ['a viewer', { as: 'viewer' }, 403],
    ['a signed-out person', { as: null }, 401],
    ['a missing Origin', { origin: null }, 403],
    ['a foreign Origin', { origin: 'https://evil.example' }, 403],
    ['no Content-Length', { length: 'omit' }, 411],
    ['a claimed length over 1 MB', { length: 1_048_577 }, 413],
  ];

  test.each(REFUSED)('criterion 11: %s is refused and nothing changes', async (_what, options, status) => {
    const p = await planned(env);
    const reply = await post(p, { decision: 'approve' }, options);
    expect(reply.status, reply.text).toBe(status);
    expect(await stored(env, p)).toEqual(UNTOUCHED);
  });

  test('criterion 11: a body over 1 MB gets 413', async () => {
    const p = await planned(env);
    const reply = await post(p, { decision: 'reject', note: 'x'.repeat(1_100_000) });
    expect(reply.status, reply.text).toBe(413);
    expect(await stored(env, p)).toEqual(UNTOUCHED);
  });

  test('criterion 11: a person made inactive or a viewer after signing in cannot decide', async () => {
    const p = await planned(env);
    const { id } = env.w.staff.approver.person;
    for (const [change, back, status] of [
      [`role = 'viewer'`, `role = 'approver'`, 403],
      [`active = false`, `active = true`, 401], // last: it also ends the person's sessions
    ] as const) {
      await sql(env.w.stack.owner, `update users set ${change} where id = '${id}'`);
      try {
        expect((await post(p, { decision: 'approve' }, { as: 'approver' })).status).toBe(status);
      } finally {
        await sql(env.w.stack.owner, `update users set ${back} where id = '${id}'`);
      }
    }
    // Signed in again for the tests that follow.
    env.w.staff.approver.token = (await signedIn(env.w.app, env.w.provider, env.w.staff.approver.person)).token;
    expect(await stored(env, p)).toEqual(UNTOUCHED);
  });

  test('criterion 11: signed out, the plan page goes to /sign-in; a viewer can read it', async () => {
    const p = await planned(env, plan({ summary: 'SENTINELsummary' }));
    const out = await page(env.w, planPath(p), null);
    expect([out.status, out.location]).toEqual([307, '/sign-in']);
    expect(out.html).not.toContain('SENTINELsummary');
    const viewer = await page(env.w, planPath(p), 'viewer');
    expect(viewer.status).toBe(200);
    expect(viewer.text).toContain('SENTINELsummary');
  });
});

describe('criterion 12: unknown ids and other clients', () => {
  test("criterion 12: the API gives 404 for another client's plan, unknown ids and malformed ids, and changes nothing", async () => {
    const mine = await planned(env);
    const theirs = await planned(env);
    const cases: [string, string, string][] = [
      ["another client's plan", mine.clientId, theirs.planId],
      ['my plan under another client', theirs.clientId, mine.planId],
      ['an unknown client', randomUUID(), mine.planId],
      ['an unknown plan', mine.clientId, randomUUID()],
      ['a malformed client', 'nope', mine.planId],
      ['a malformed plan', mine.clientId, 'nope'],
      ['a campaign id as the plan', mine.clientId, mine.campaignId],
    ];
    for (const [what, clientId, planId] of cases) {
      for (const decision of ['approve', 'reject']) {
        const reply = await decide(env, clientId, planId, { decision });
        expect(reply.status, `${what}: ${reply.text}`).toBe(404);
        expect(reply.json.message, what).toBeTruthy();
      }
    }
    expect(await stored(env, mine)).toEqual(UNTOUCHED);
    expect(await stored(env, theirs)).toEqual(UNTOUCHED);
    await ok(mine, { decision: 'approve' });
  });

  test("criterion 12: a decided plan of another client still gets 404, not 200 or 409", async () => {
    const mine = await planned(env);
    const theirs = await planned(env);
    await ok(theirs, { decision: 'approve' });
    for (const decision of ['approve', 'reject']) {
      expect((await decide(env, mine.clientId, theirs.planId, { decision })).status).toBe(404);
    }
  });

  test("criterion 12: the plan page gives 404 and shows nothing of another client's plan or objections", async () => {
    const mine = await planned(env);
    const theirs = await generate(env, await seed(env.db), {
      lead: [plan({ summary: 'SENTINELtheirs' })],
      critic: [objections(objection('SENTINELobjection')), objections(objection('SENTINELobjection'))],
    });
    expect((await page(env.w, planPath(theirs))).status).toBe(200);
    const paths = [
      planPath({ clientId: mine.clientId, campaignId: theirs.campaignId }),
      planPath({ clientId: theirs.clientId, campaignId: mine.campaignId }),
      planPath({ clientId: mine.clientId, campaignId: randomUUID() }),
      planPath({ clientId: randomUUID(), campaignId: mine.campaignId }),
      planPath({ clientId: 'nope', campaignId: mine.campaignId }),
      planPath({ clientId: mine.clientId, campaignId: 'nope' }),
    ];
    for (const path of paths) {
      const got = await page(env.w, path);
      expect(got.status, path).toBe(404);
      expect(got.html, path).not.toContain('SENTINEL');
    }
    const own = await page(env.w, planPath(mine));
    expect(own.status).toBe(200);
    expect(own.html).not.toContain('SENTINEL');
  });
});

describe('criterion 13: the database fails or is slow', () => {
  test.each([
    ['the campaign', (p: Planned) => `select 1 from campaigns where id = '${p.campaignId}' for update`],
    ['the plan', (p: Planned) => `select 1 from campaign_plans where id = '${p.planId}' for update`],
    ['the sessions table', () => `lock table sessions in access exclusive mode`],
  ])('criterion 13: with %s locked, the reply is 503 within 10 s, and sending again is safe', async (_what, lock) => {
    const p = await planned(env);
    await whileLocked(env, lock(p), async () => {
      const reply = await post(p, { decision: 'approve' });
      expect(reply.status, reply.text).toBe(503);
      expect(reply.ms).toBeLessThan(10_000);
      expect(reply.json.message).toMatch(/may not have been saved/i);
      expect(reply.json.message).toMatch(/safe to send it again/i);
    });
    expect(await stored(env, p)).toEqual(UNTOUCHED);
    await ok(p, { decision: 'approve' });
    expect(await stored(env, p)).toMatchObject({ plan: 'approved', campaign: 'active', audit: ['plan.approved'] });
  }, 60_000);
});

describe('criterion 14: no logs of text, no calls, no actions', () => {
  test('criterion 14: deciding adds no action or AI run, and logs hold no plan, note or objection text', async () => {
    const p = await generate(env, await seed(env.db), {
      lead: [plan({ summary: 'SENTINELplantext' })],
      critic: [objections(objection('SENTINELobjectiontext')), objections()],
    });
    const counts = () =>
      sql(env.w.stack.owner, `select concat_ws(' ', (select count(*) from actions), (select count(*) from agent_runs),
        (select count(*) from content_items))`);
    const before = await counts();
    await page(env.w, planPath(p));
    expect((await post(p, { decision: 'send_back', note: 'SENTINELnote\u0000' })).status).toBe(400);
    await ok(p, { decision: 'send_back', note: 'SENTINELnote' });
    expect((await post(p, { decision: 'reject', note: 'SENTINELnote2' })).status).toBe(409);
    const failing = await planned(env, plan({ summary: 'SENTINELplantext' }));
    await sql(env.w.stack.owner, `create function p007_log() returns trigger language plpgsql as $$ begin raise exception 'failed for %', new.note; end $$;
      create trigger p007_log before update on campaign_plans for each row execute function p007_log()`);
    try {
      expect((await post(failing, { decision: 'send_back', note: 'SENTINELnote3' })).status).toBe(503);
    } finally {
      await sql(env.w.stack.owner, `drop trigger p007_log on campaign_plans; drop function p007_log()`);
    }
    const approved = await planned(env);
    await ok(approved, { decision: 'approve' });
    expect(await counts()).toBe(before);
    expect(env.w.app.proc.output()).not.toContain('SENTINELnote');
    expect(env.w.app.proc.output()).not.toContain('SENTINELplantext');
    expect(env.w.app.proc.output()).not.toContain('SENTINELobjectiontext');
  });

  test('criterion 14: a plan already replaced cannot be decided again', async () => {
    const p = await planned(env);
    await decideInDb(env, p.planId, 'replaced');
    const before = await stored(env, p);
    expect((await post(p, { decision: 'approve' })).status).toBe(409);
    expect(await stored(env, p)).toEqual(before);
  });
});
