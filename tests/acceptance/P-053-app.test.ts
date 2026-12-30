// P-053 criteria 1 to 5, 7 to 12, 14 and 15: the built app. No worker runs after the queue is made, so jobs
// stay waiting, and their later states are written straight into the database, as the worker would leave them.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { MONDAY, brief, plan, seed, type Ids } from './P-006-helpers';
import { addPlan, closeEnvironment, decideInDb, environment, planPath, whileLocked, type Env } from './P-007-helpers';
import { listen, secretUrl } from './health-page';
import { staffApp, stopApp, type App } from './P-033-helpers';
import { openBrowser } from './P-049-helpers';
import {
  COST, FINISHED, KEY, NEXT, NOT_STARTED, RUNNING, UNKNOWN, WAITING, againPath, campaigns, failed, form, fresh, jobs,
  planAgain, requested, send, sentBack, setJob, startPath, startPlanning, totals, view, withWorker,
} from './P-053-helpers';

let env: Env;
/** The same app and database, with a queue that accepts the connection and never answers. */
let noQueue: App;

beforeAll(async () => {
  env = await environment('p053app');
  // The worker makes the queue. It is stopped again so that jobs stay waiting.
  await withWorker(env, {}, async () => {});
  const port = await listen(() => {});
  noQueue = await staffApp(env.w.stack, env.w.provider.issuer, { [KEY]: '', QUEUE_DATABASE_URL: secretUrl(port) });
}, 500_000);
afterAll(async () => {
  await stopApp(noQueue);
  await closeEnvironment(env);
}, 60_000);

const clientPath = (clientId: string) => `/clients/${clientId}`;
const person = (role: 'owner' | 'approver' | 'viewer') => env.w.staff[role].person.id;

/** Presses Start planning for a new client and returns the campaign it made. */
async function started(): Promise<Ids> {
  const { clientId } = await fresh(env);
  const reply = await startPlanning(env, clientId);
  expect(reply.status, reply.text).toBe(303);
  const [campaign] = await campaigns(env, clientId);
  return { clientId, campaignId: campaign!.id };
}

async function fromOtherApp(path: string, app: App) {
  const response = await fetch(`${new URL(app.url).origin}${path}`, {
    headers: { cookie: `rmp_session=${env.w.staff.approver.token}` },
    signal: AbortSignal.timeout(20_000),
  });
  const html = (await response.text()).replace(/<!--[\s\S]*?-->/g, '');
  return { status: response.status, html };
}

// ---------------------------------------------------------------- criterion 1
describe('criterion 1: Start planning on the client page', () => {
  test.each(['approver', 'owner'] as const)('criterion 1: an %s gets the button for a confirmed, complete brief', async (role) => {
    const { clientId } = await fresh(env);
    const seen = await view(env, clientPath(clientId), role);
    expect(seen.planning).toEqual(['Start planning']);
    expect(seen.text).toContain(COST);
    expect(seen.text.indexOf('Start planning')).toBeLessThan(seen.text.indexOf('No campaigns yet.'));
    const got = await form(env, clientPath(clientId), 'Start planning', role);
    expect(got).toMatchObject({ action: startPath(clientId), method: 'post' });
    expect(Object.keys(got.fields)).toEqual(['request']);
    expect(got.fields.request).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect((await form(env, clientPath(clientId), 'Start planning', role)).fields.request).not.toBe(got.fields.request);
  });

  test('criterion 1: a viewer gets no button', async () => {
    const { clientId } = await fresh(env);
    expect((await view(env, clientPath(clientId), 'approver')).planning).toEqual(['Start planning']);
    const seen = await view(env, clientPath(clientId), 'viewer');
    expect(seen.planning).toEqual([]);
    expect(seen.text).not.toContain(COST);
  });

  test('criterion 1: only done campaigns on the brief still give the button', async () => {
    const ids = await seed(env.db, { status: 'done' });
    expect((await view(env, clientPath(ids.clientId))).planning).toEqual(['Start planning']);
  });

  test.each(['planning', 'active', 'paused'] as const)('criterion 1: a %s campaign on the brief means no button', async (status) => {
    const open = await seed(env.db, { status });
    const { clientId } = await fresh(env);
    expect((await view(env, clientPath(clientId))).planning).toEqual(['Start planning']);
    expect((await view(env, clientPath(open.clientId))).planning).toEqual([]);
  });

  test('criterion 1: an open campaign on an older brief does not stop the newest confirmed one', async () => {
    const ids = await seed(env.db);
    await env.db.owner.client_briefs.create({
      data: { client_id: ids.clientId, version: 2, data: brief(), confirmed_by: env.db.approver, confirmed_at: new Date() },
    });
    expect((await view(env, clientPath(ids.clientId))).planning).toEqual(['Start planning']);
  });

  test('criterion 1: an unconfirmed newest brief, or a confirmed but incomplete one, gives no button', async () => {
    const good = await fresh(env);
    expect((await view(env, clientPath(good.clientId))).planning).toEqual(['Start planning']);

    const unconfirmed = await fresh(env, { confirmed: false });
    const newer = await fresh(env);
    await env.db.owner.client_briefs.create({ data: { client_id: newer.clientId, version: 2, data: brief() } });
    const incomplete = await fresh(env, { brief: { business: { website: 'https://bakery.test' } } });
    for (const { clientId } of [unconfirmed, newer, incomplete]) {
      const seen = await view(env, clientPath(clientId));
      expect(seen.status).toBe(200);
      expect(seen.planning).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------- criterion 2
describe('criterion 2: pressing Start planning', () => {
  test('criterion 2: one campaign, planning, on that brief, named by number, one job, and its page', async () => {
    const { clientId, briefId } = await fresh(env);
    for (const name of ['Old one', 'Old two']) {
      await env.db.owner.campaigns.create({ data: { client_id: clientId, brief_id: briefId, name, status: 'done' } });
    }
    const got = await form(env, clientPath(clientId), 'Start planning');
    const reply = await send(env, got.action, got.fields);
    expect(reply.status, reply.text).toBe(303);
    const all = await campaigns(env, clientId);
    expect(all).toHaveLength(3);
    const made = all[2]!;
    expect(made).toMatchObject({ name: 'Campaign 3', status: 'planning', brief_id: briefId });
    expect(reply.path).toBe(planPath({ clientId, campaignId: made.id }));
    const queued = await jobs(env, clientId);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.data).toEqual({ clientId, campaignId: made.id });
    expect(queued[0]).toMatchObject({ state: 'created', retry_limit: 0 });
    const seen = await view(env, reply.path);
    expect(seen.text).toContain(WAITING);
    expect(seen.planning).toEqual([]);
  });

  test('criterion 2: in the browser, the button goes to the campaign page', async () => {
    const { clientId } = await fresh(env);
    const b = await openBrowser(env.w);
    try {
      await b.as('owner');
      await b.goto(clientPath(clientId));
      await b.evaluate(`[...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === 'Start planning').click()`);
      await b.waitFor('the campaign page', async () =>
        b.evaluate<boolean>(`location.pathname.includes('/campaigns/') && document.querySelector('main').innerText.includes(${JSON.stringify(WAITING)})`),
      );
      const [campaign] = await campaigns(env, clientId);
      expect(await b.evaluate('location.pathname')).toBe(planPath({ clientId, campaignId: campaign!.id }));
      expect(campaign!.name).toBe('Campaign 1');
    } finally {
      await b.close();
    }
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 3
describe('criterion 3: the buttons on the campaign page', () => {
  test('criterion 3: a planning campaign with no plan offers Start planning, to owners and approvers only', async () => {
    const ids = await seed(env.db);
    for (const role of ['owner', 'approver'] as const) {
      const seen = await view(env, planPath(ids), role);
      expect(seen.planning).toEqual(['Start planning']);
      for (const words of [NOT_STARTED, COST, 'No plan yet.']) expect(seen.text).toContain(words);
    }
    const viewer = await view(env, planPath(ids), 'viewer');
    expect(viewer.planning).toEqual([]);
    expect(viewer.text).toContain(`${NOT_STARTED} An approver or owner can start it.`);
    const got = await form(env, planPath(ids), 'Start planning');
    expect(got).toMatchObject({ action: againPath(ids), method: 'post', fields: { version: '0' } });
    expect(Object.keys(got.fields).sort()).toEqual(['request', 'version']);

    const reply = await send(env, got.action, got.fields);
    expect(reply.status, reply.text).toBe(303);
    expect(reply.path).toBe(planPath(ids));
    expect(await jobs(env, ids.clientId)).toMatchObject([{ data: ids, state: 'created' }]);
  });

  test('criterion 3: a sent back plan offers Plan again, which queues one job', async () => {
    const p = await sentBack(env);
    const seen = await view(env, planPath(p));
    expect(seen.planning).toEqual(['Plan again']);
    for (const words of [NEXT, COST, 'Spend less']) expect(seen.text).toContain(words);
    expect((await view(env, planPath(p), 'viewer')).planning).toEqual([]);

    const got = await form(env, planPath(p), 'Plan again');
    expect(got).toMatchObject({ action: againPath(p), method: 'post', fields: { version: '1' } });
    const reply = await send(env, got.action, got.fields);
    expect(reply.status, reply.text).toBe(303);
    expect(reply.path).toBe(planPath(p));
    const queued = await jobs(env, p.clientId);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.data).toEqual({ clientId: p.clientId, campaignId: p.campaignId });
    expect(await campaigns(env, p.clientId)).toHaveLength(1);
    const after = await view(env, planPath(p));
    expect(after.text).toContain(WAITING);
    expect(after.planning).toEqual([]);
  });

  test('criterion 3: none while a plan awaits a decision, or once the campaign is active, paused or done', async () => {
    const control = await sentBack(env);
    expect((await view(env, planPath(control))).planning).toEqual(['Plan again']);

    const waiting = await addPlan(env, await seed(env.db), plan());
    expect((await view(env, planPath(waiting))).planning).toEqual([]);
    for (const status of ['active', 'paused', 'done'] as const) {
      expect((await view(env, planPath(await seed(env.db, { status })))).planning, `${status}, no plan`).toEqual([]);
      const p = await sentBack(env, { status });
      expect((await view(env, planPath(p))).planning, `${status}, sent back`).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------- criterion 4
describe('criterion 4: pressing more than once', () => {
  test('criterion 4: the same button twice makes one campaign, one job and one audit row', async () => {
    const { clientId } = await fresh(env);
    const id = randomUUID();
    const first = await startPlanning(env, clientId, id);
    const second = await startPlanning(env, clientId, id);
    expect([first.status, second.status]).toEqual([303, 303]);
    expect(second.path).toBe(first.path);
    expect(await campaigns(env, clientId)).toHaveLength(1);
    const queued = await jobs(env, clientId);
    expect(queued).toHaveLength(1);
    // Longer than the longest planning run, so that the job is not freed while paid calls still run.
    expect(queued[0]!.expire_seconds).toBeGreaterThanOrEqual(1840);
    expect(await requested(env, clientId)).toHaveLength(1);
  });

  test.each([
    ['one page', 1],
    ['two pages', 2],
  ])('criterion 4: Start planning 8 times at once from %s makes one campaign and one job', async (_name, pages) => {
    const { clientId } = await fresh(env);
    const ids = Array.from({ length: pages }, () => randomUUID());
    const replies = await Promise.all(Array.from({ length: 8 }, (_, i) => startPlanning(env, clientId, ids[i % pages])));
    expect(replies.map((r) => r.status)).toEqual(Array(8).fill(303));
    const all = await campaigns(env, clientId);
    expect(all).toHaveLength(1);
    expect(new Set(replies.map((r) => r.path))).toEqual(new Set([planPath({ clientId, campaignId: all[0]!.id })]));
    expect(await jobs(env, clientId)).toHaveLength(1);
    expect(await requested(env, clientId)).toHaveLength(1);
  });

  test.each([
    ['one page', 1],
    ['two pages', 2],
  ])('criterion 4: Plan again 8 times at once from %s makes one job', async (_name, pages) => {
    const p = await sentBack(env);
    const ids = Array.from({ length: pages }, () => randomUUID());
    const replies = await Promise.all(Array.from({ length: 8 }, (_, i) => planAgain(env, p, 1, ids[i % pages])));
    expect(replies.map((r) => r.status)).toEqual(Array(8).fill(303));
    expect(await jobs(env, p.clientId)).toHaveLength(1);
  });

  test('criterion 4: a loaded Plan again button starts at most one job, even after that job failed', async () => {
    const p = await sentBack(env);
    const id = randomUUID();
    expect((await planAgain(env, p, 1, id)).status).toBe(303);
    await setJob(env, p.campaignId, 'completed', { status: 'timeout' });
    expect((await planAgain(env, p, 1, id)).status).toBe(303);
    expect((await jobs(env, p.clientId)).map((j) => j.state)).toEqual(['completed']);
    // A newly loaded page does start another.
    expect((await planAgain(env, p, 1)).status).toBe(303);
    expect((await jobs(env, p.clientId)).map((j) => j.state)).toEqual(['completed', 'created']);
  });

  test('criterion 4: a loaded Start planning button starts at most one job, even after that job failed', async () => {
    const { clientId } = await fresh(env);
    const id = randomUUID();
    expect((await startPlanning(env, clientId, id)).status).toBe(303);
    const [campaign] = await campaigns(env, clientId);
    await setJob(env, campaign!.id, 'failed');
    expect((await startPlanning(env, clientId, id)).status).toBe(303);
    expect((await jobs(env, clientId)).map((j) => j.state)).toEqual(['failed']);
    expect(await campaigns(env, clientId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- criterion 5
describe('criterion 5: a press from an out-of-date page', () => {
  async function nothing(press: () => ReturnType<typeof send>, goesTo: string) {
    const before = await totals(env);
    const reply = await press();
    expect(reply.status, reply.text).toBe(303);
    expect(reply.path).toBe(goesTo);
    expect(await totals(env)).toBe(before);
  }

  test('criterion 5: a newer plan version exists', async () => {
    const p = await sentBack(env);
    const two = await addPlan(env, p, plan(), 2);
    await decideInDb(env, two.planId, 'rejected', 'again');
    await nothing(() => planAgain(env, p, 1), planPath(p));
    await nothing(() => planAgain(env, p, 0), planPath(p));
  });

  test('criterion 5: a plan now awaits a decision', async () => {
    const p = await addPlan(env, await seed(env.db), plan());
    await nothing(() => planAgain(env, p, 1), planPath(p));
  });

  test.each(['active', 'paused', 'done'] as const)('criterion 5: the campaign is now %s', async (status) => {
    const p = await sentBack(env, { status });
    await nothing(() => planAgain(env, p, 1), planPath(p));
  });

  test('criterion 5: Start planning when another open campaign now exists goes to it', async () => {
    const ids = await seed(env.db);
    await nothing(() => startPlanning(env, ids.clientId), planPath(ids));
  });

  test('criterion 5: Start planning when the newest brief is no longer confirmed or complete goes to the client', async () => {
    const newer = await fresh(env);
    await env.db.owner.client_briefs.create({ data: { client_id: newer.clientId, version: 2, data: brief() } });
    const incomplete = await fresh(env, { brief: { business: { website: 'https://bakery.test' } } });
    for (const { clientId } of [newer, incomplete]) await nothing(() => startPlanning(env, clientId), clientPath(clientId));
  });
});

// ---------------------------------------------------------------- criteria 7, 3 and 8
describe('criterion 7: the status on the campaign page', () => {
  test('criterion 7: waiting, running, then finished, with no button', async () => {
    const ids = await started();
    let seen = await view(env, planPath(ids));
    expect(seen.text).toContain(WAITING);
    expect(seen.planning).toEqual([]);
    await setJob(env, ids.campaignId, 'active');
    seen = await view(env, planPath(ids));
    expect(seen.text).toContain(RUNNING);
    expect(seen.planning).toEqual([]);
    await setJob(env, ids.campaignId, 'completed', { status: 'done' });
    seen = await view(env, planPath(ids));
    expect(seen.text).toContain(FINISHED);
    expect(seen.text).not.toMatch(/failed/i);
    expect(seen.planning).toEqual([]);
  });

  const GENERAL = 'something went wrong while planning';
  test.each([
    ['not_set_up', 'AI is not set up'],
    ['bad_provider', 'the AI provider setting is wrong'],
    ['cap_reached', 'the monthly AI cap is reached'],
    ['kill_switch', 'the kill switch is on'],
    ['too_long', 'the brief is too long'],
    ['deadline_passed', "the goal's deadline in the brief has passed"],
    ['no_channels', 'no channel in the brief can be used'],
    ['bad_brief', 'the brief is not complete'],
    ['brief_not_confirmed', 'the brief is not confirmed'],
    ['checks_failed', 'the plan broke the budget, date or channel rules twice'],
    ['timeout', 'the AI did not answer in time'],
    ['model_error', GENERAL],
    ['bad_output', GENERAL],
    ['bad_request', GENERAL],
    ['SENTINELstatus', GENERAL],
    ['toString', GENERAL],
  ])('criterion 7: %s is said in words, and the button is back', async (status, reason) => {
    const ids = await started();
    await setJob(env, ids.campaignId, 'completed', { status, detail: 'SENTINELdetail' });
    const seen = await view(env, planPath(ids));
    expect(seen.text).toContain(failed(reason));
    expect(seen.text).not.toContain('SENTINEL');
    if (status.includes('_')) expect(seen.text).not.toContain(status);
    expect(seen.planning).toEqual(['Start planning']);
    expect(seen.text).not.toContain(NOT_STARTED);
  });

  test('criterion 7: a crashed job reads as a general failure, and a viewer sees it with no button', async () => {
    const ids = await started();
    await setJob(env, ids.campaignId, 'failed', { message: 'SENTINELcrash' });
    for (const role of ['approver', 'viewer'] as const) {
      const seen = await view(env, planPath(ids), role);
      expect(seen.text).toContain(failed(GENERAL));
      expect(seen.text).not.toContain('SENTINEL');
      expect(seen.planning).toEqual(role === 'viewer' ? [] : ['Start planning']);
    }
  });

  test('criterion 7: after a send back, a failure replaces the next-version sentence and Plan again is back', async () => {
    const p = await sentBack(env);
    await planAgain(env, p, 1);
    await setJob(env, p.campaignId, 'completed', { status: 'cap_reached' });
    const seen = await view(env, planPath(p));
    expect(seen.text).toContain(failed('the monthly AI cap is reached'));
    expect(seen.text).not.toContain(NEXT);
    expect(seen.planning).toEqual(['Plan again']);
  });

  test.each(['not_planning', 'already_planned'])('criterion 7: %s shows no failure', async (status) => {
    const p = await sentBack(env);
    await planAgain(env, p, 1);
    await setJob(env, p.campaignId, 'completed', { status });
    const seen = await view(env, planPath(p));
    expect(seen.planning).toEqual(['Plan again']);
    expect(seen.text).not.toMatch(/failed|went wrong/i);
    expect(seen.text).not.toContain(status);
  });

  test('criterion 7: only the latest job is shown', async () => {
    const ids = await started();
    await setJob(env, ids.campaignId, 'completed', { status: 'timeout' });
    expect((await planAgain(env, ids, 0)).status).toBe(303);
    const seen = await view(env, planPath(ids));
    expect(seen.text).toContain(WAITING);
    expect(seen.text).not.toMatch(/failed/i);
  });
});

test('criterion 8: a job from before the newest plan was decided is not the current status', async () => {
  const ids = await started();
  await setJob(env, ids.campaignId, 'completed', { status: 'timeout' });
  expect((await view(env, planPath(ids))).text).toContain(failed('the AI did not answer in time'));
  const p = await addPlan(env, ids, plan({ starts_on: MONDAY }));
  await decideInDb(env, p.planId, 'rejected', 'Spend less');
  const seen = await view(env, planPath(p));
  expect(seen.text).toContain(NEXT);
  expect(seen.text).not.toMatch(/failed|finished|did not answer/i);
  expect(seen.planning).toEqual(['Plan again']);
});

// ---------------------------------------------------------------- criterion 9
describe('criterion 9: the queue does not answer', () => {
  const MESSAGE = 'The database did not answer, so planning may not have started. Go back and press the button again. It will not start twice.';

  test('criterion 9: both pages still load, and the campaign page says the status is unknown', async () => {
    const p = await sentBack(env);
    const campaign = await fromOtherApp(planPath(p), noQueue);
    expect(campaign.status).toBe(200);
    expect(campaign.html).toContain(UNKNOWN);
    expect(campaign.html).toMatch(/<button[^>]*>\s*Plan again/);
    expect(campaign.html).not.toMatch(/sentinelpw|sentineluser/i);
    expect((await fromOtherApp(clientPath(p.clientId), noQueue)).status).toBe(200);
  }, 60_000);

  test('criterion 9: Start planning gets 503 in time, and pressing the same button again finishes it', async () => {
    const { clientId } = await fresh(env);
    const id = randomUUID();
    const refused = await startPlanning(env, clientId, id, { app: noQueue });
    expect(refused.status, refused.text).toBe(503);
    expect(refused.ms).toBeLessThan(10_000);
    expect(refused.text).toContain(MESSAGE);
    expect(refused.text).not.toMatch(/sentinelpw|sentineluser|postgres:/i);
    // The campaign was saved, so the way back is to it: the client page no longer has the button.
    for (const c of await campaigns(env, clientId)) {
      expect(refused.text).toContain(`href="${planPath({ clientId, campaignId: c.id })}"`);
      expect(refused.text).toContain('Back to the campaign');
    }

    const again = await startPlanning(env, clientId, id);
    expect(again.status, again.text).toBe(303);
    const all = await campaigns(env, clientId);
    expect(all).toHaveLength(1);
    expect(again.path).toBe(planPath({ clientId, campaignId: all[0]!.id }));
    expect(await jobs(env, clientId)).toHaveLength(1);
    expect(await requested(env, clientId)).toHaveLength(1);
  }, 60_000);

  test('criterion 9: Plan again gets 503 in time, and pressing the same button again finishes it', async () => {
    const p = await sentBack(env);
    const id = randomUUID();
    const refused = await planAgain(env, p, 1, id, { app: noQueue });
    expect(refused.status, refused.text).toBe(503);
    expect(refused.ms).toBeLessThan(10_000);
    expect(refused.text).toContain(MESSAGE);
    expect((await planAgain(env, p, 1, id)).status).toBe(303);
    expect(await jobs(env, p.clientId)).toHaveLength(1);
    expect(await requested(env, p.clientId)).toHaveLength(1);
  }, 60_000);

  test('criterion 9: a stalled database gets 503 in time and saves nothing, and the same button then works', async () => {
    const { clientId } = await fresh(env);
    const id = randomUUID();
    const before = await totals(env);
    await whileLocked(env, `select 1 from clients where id = '${clientId}' for update`, async () => {
      const refused = await startPlanning(env, clientId, id);
      expect(refused.status, refused.text).toBe(503);
      expect(refused.ms).toBeLessThan(10_000);
    });
    expect(await totals(env)).toBe(before);
    expect((await startPlanning(env, clientId, id)).status).toBe(303);
    expect(await campaigns(env, clientId)).toHaveLength(1);
    expect(await jobs(env, clientId)).toHaveLength(1);
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 10
describe('criterion 10: the audit row', () => {
  test.each(['approver', 'owner'] as const)('criterion 10: one row for each request an %s makes', async (role) => {
    const { clientId } = await fresh(env);
    const first = randomUUID();
    expect((await startPlanning(env, clientId, first, { as: role })).status).toBe(303);
    const [campaign] = await campaigns(env, clientId);
    await setJob(env, campaign!.id, 'failed');
    const second = randomUUID();
    expect((await planAgain(env, { clientId, campaignId: campaign!.id }, 0, second, { as: role })).status).toBe(303);
    const audit = await requested(env, clientId);
    expect(audit.map((a) => ({ client: a.client_id, subject: a.subject, detail: a.detail }))).toEqual(
      [first, second].map((request) => ({ client: clientId, subject: campaign!.id, detail: { by: person(role), request } })),
    );
  });

  test('criterion 10: the database function refuses a viewer, a foreign campaign and every other login', async () => {
    const mine = await seed(env.db);
    const theirs = await seed(env.db);
    const id = randomUUID();
    const call = (url: string, by: string, campaignId = mine.campaignId) =>
      sql(url, `select planning_requested('${mine.clientId}', '${campaignId}', '${by}', '${id}')`);
    const web = env.w.stack.urls.web;
    expect(await call(web, person('viewer'))).toBe('f');
    await expect(call(web, person('approver'), theirs.campaignId)).rejects.toThrow();
    await expect(call(env.w.stack.urls.agent, person('approver'))).rejects.toThrow(/permission denied/);
    expect(await requested(env, mine.clientId)).toEqual([]);
    expect(await call(web, person('approver'))).toBe('t');
    expect(await call(web, person('approver'))).toBe('t');
    expect(await requested(env, mine.clientId)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- criterion 11
describe('criterion 11: refused requests change and queue nothing', () => {
  let open: Ids;
  let none: { clientId: string };
  beforeAll(async () => {
    open = await sentBack(env);
    none = await fresh(env);
  });

  const both = () => [
    { path: startPath(none.clientId), body: { request: randomUUID() } as Record<string, string> },
    { path: againPath(open), body: { request: randomUUID(), version: '1' } as Record<string, string> },
  ];

  async function refused(path: string, body: string | Record<string, string>, status: number, options = {}) {
    const before = await totals(env);
    const reply = await send(env, path, body, options);
    expect(reply.status, `${path}: ${reply.text}`).toBe(status);
    expect(await totals(env)).toBe(before);
    return reply;
  }

  test.each([
    ['a viewer', { as: 'viewer' as const }, 403],
    ['someone signed out', { as: null }, 401],
    ['a missing Origin', { origin: null }, 403],
    ['a foreign Origin', { origin: 'https://evil.test' }, 403],
  ])('criterion 11: %s', async (_name, options, status) => {
    for (const { path, body } of both()) await refused(path, body, status, options);
  });

  test('criterion 11: no Content-Length, or over 1 KB', async () => {
    const UNREAD = 'This request could not be read. Nothing was started. Go back and press the button again.';
    for (const { path, body } of both()) {
      expect((await refused(path, body, 400, { length: 'omit' })).text).toContain(UNREAD);
      await refused(path, `${new URLSearchParams(body)}&pad=${'x'.repeat(2000)}`, 400);
      await refused(path, `${new URLSearchParams(body)}${'&'.repeat(1100)}`, 400);
    }
  });

  test('criterion 11: missing, malformed or extra fields', async () => {
    for (const { path, body } of both()) {
      const good = new URLSearchParams(body).toString();
      for (const bad of ['', 'request=', 'request=not-a-uuid', `${good}&extra=1`, `${good}&request=${randomUUID()}`]) {
        await refused(path, bad, 400);
      }
      const withoutRequest = new URLSearchParams(body);
      withoutRequest.delete('request');
      await refused(path, withoutRequest.toString(), 400);
    }
    const id = randomUUID();
    await refused(againPath(open), { request: id }, 400);
    for (const version of ['', 'x', '-1', '1.5', '1e3', ' 1']) await refused(againPath(open), { request: id, version }, 400);
    await refused(startPath(none.clientId), { request: id, version: '0' }, 400);
  });

  test('criterion 11: unknown or malformed ids, and another client\'s campaign, get 404', async () => {
    const other = await sentBack(env);
    const request = randomUUID();
    for (const clientId of [randomUUID(), 'not-an-id']) {
      await refused(startPath(clientId), { request }, 404);
      await refused(againPath({ clientId, campaignId: open.campaignId }), { request, version: '1' }, 404);
    }
    for (const campaignId of [randomUUID(), 'not-an-id', other.campaignId]) {
      const reply = await refused(againPath({ clientId: open.clientId, campaignId }), { request, version: '1' }, 404);
      expect(reply.text).toContain('Campaign not found');
      expect(reply.text).toContain('This client has no such campaign.');
    }
  });

  test('criterion 11: someone who loses their role after the first check gets 403', async () => {
    const { clientId } = await fresh(env);
    const who = person('approver');
    // Demotes the approver inside the request's own transaction, after its first check of their role.
    await sql(
      env.w.stack.owner,
      `create function p053_demote() returns trigger language plpgsql security definer set search_path = public as
         $f$ begin update users set role = 'viewer' where id = '${who}'; return new; end $f$;
       create trigger p053_demote before insert on campaigns for each row when (new.client_id = '${clientId}')
         execute function p053_demote()`,
    );
    try {
      await refused(startPath(clientId), { request: randomUUID() }, 403);
      expect(await campaigns(env, clientId)).toEqual([]);
    } finally {
      await sql(env.w.stack.owner, 'drop trigger p053_demote on campaigns; drop function p053_demote()');
      await sql(env.w.stack.owner, `update users set role = 'approver' where id = '${who}'`);
    }
  });
});

// ---------------------------------------------------------------- criterion 12
test("criterion 12: another client's campaign, status and failure are never shown", async () => {
  const theirs = await started();
  await env.db.owner.campaigns.update({ where: { id: theirs.campaignId }, data: { name: 'SENTINELtheirs' } });
  await setJob(env, theirs.campaignId, 'completed', { status: 'cap_reached' });
  const mine = await seed(env.db);

  for (const path of [clientPath(mine.clientId), planPath(mine)]) {
    const seen = await view(env, path);
    expect(seen.status).toBe(200);
    expect(seen.text).not.toMatch(/SENTINEL|cap is reached|waiting to start|failed/);
  }
  const crossed = await view(env, planPath({ clientId: mine.clientId, campaignId: theirs.campaignId }));
  expect(crossed.status).toBe(404);
  expect(crossed.text).not.toMatch(/SENTINEL|cap is reached/);
});

test('criterion 12: viewers see the status but no buttons', async () => {
  const ids = await started();
  const waiting = await view(env, planPath(ids), 'viewer');
  expect(waiting.text).toContain(WAITING);
  expect(waiting.planning).toEqual([]);
  expect(waiting.text).not.toContain(COST);
});

// ---------------------------------------------------------------- criterion 14
test('criterion 14: pressing logs no brief, plan or note, and makes no AI call or action', async () => {
  const data = brief({ audience: [{ who: 'SENTINELbriefword', problem: 'p' }] });
  const p = await sentBack(env, { brief: data }, 'SENTINELnote', plan({ summary: 'SENTINELplan' }));
  const none = await fresh(env, { brief: data });
  expect((await startPlanning(env, none.clientId)).status).toBe(303);
  expect((await planAgain(env, p, 1)).status).toBe(303);
  expect((await startPlanning(env, (await fresh(env, { brief: data })).clientId, randomUUID(), { app: noQueue })).status).toBe(503);
  for (const clientId of [p.clientId, none.clientId]) {
    expect(await env.db.owner.agent_runs.count({ where: { client_id: clientId } })).toBe(0);
    expect(await env.db.owner.actions.count({ where: { client_id: clientId } })).toBe(0);
  }
  for (const app of [env.w.app, noQueue]) expect(app.proc.output()).not.toContain('SENTINEL');
}, 60_000);

// ---------------------------------------------------------------- criterion 15
test('criterion 15: the old sentence is gone', async () => {
  const p = await sentBack(env);
  for (const role of ['owner', 'approver', 'viewer'] as const) {
    const seen = await view(env, planPath(p), role);
    expect(seen.text).toContain('Sent back by');
    expect(seen.text).not.toContain('does not start by itself');
  }
});
