// P-005 criteria 1 to 7, 12, 13, 14 and 16: the built app and the real worker.
// Every client's website is a loopback address, which the reader refuses, so nothing goes to a site or a provider.
// Job states and finished runs are written straight into the database, as the worker would leave them.
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { kill, sql, until } from './P-001-helpers';
import { setupStack, worker } from './P-002-helpers';
import { closeWorld, create, page, saved, submission, type World } from './P-003-helpers';
import { buildApp, listen, secretUrl } from './health-page';
import { addPerson, fakeProvider, signedIn, staffApp, type App } from './P-033-helpers';

const KEY = 'MARKETING_ANTHROPIC_API_KEY';
const SITE = 'http://127.0.0.1:1/';

let w: World;

beforeAll(async () => {
  await buildApp();
  const stack = await setupStack('p005a');
  const provider = await fakeProvider();
  const app = await staffApp(stack, provider.issuer, { [KEY]: '' });
  const staff = {} as World['staff'];
  for (const role of ['owner', 'approver', 'viewer'] as const) {
    const person = await addPerson(stack.owner, role);
    staff[role] = { person, token: (await signedIn(app, provider, person)).token };
  }
  w = { stack, provider, app, origin: new URL(app.url).origin, staff };
  // The worker makes the queue. It is stopped again so that jobs stay waiting.
  await withWorker('', async () => {});
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

async function withWorker(key: string, work: (output: () => string) => Promise<void>) {
  const proc = worker({ ...w.stack.env, [KEY]: key });
  try {
    await until('the worker to start', 30_000, () => {
      if (proc.child.exitCode !== null) throw new Error(`The worker exited:\n${proc.output()}`);
      return proc.output().includes('Worker started.');
    });
    await work(proc.output);
  } finally {
    await kill(proc);
  }
}

// ---------------------------------------------------------------- helpers
interface Press {
  as?: 'owner' | 'approver' | 'viewer' | null;
  origin?: string | null;
  app?: App;
}

/** The button: a plain form POST with no fields. */
function press(id: string, options: Press = {}) {
  const { as = 'approver', app = w.app, origin = new URL(app.url).origin } = options;
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '0' };
  if (as) headers.cookie = `rmp_session=${w.staff[as].token}`;
  if (origin !== null) headers.origin = origin;
  return new Promise<{ status: number; location: string; text: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: app.port, path: `/api/clients/${id}/intake`, method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, location: res.headers.location ?? '', text }));
    });
    req.setTimeout(20_000, () => req.destroy(new Error('the intake route did not answer within 20 s')));
    req.on('error', reject);
    req.end();
  });
}

async function client(brief: Record<string, unknown> = {}) {
  const business = { website: SITE, ...(brief.business as object | undefined) };
  return (await create(w, submission({ brief: { budget: { currency: 'CAD' }, ...brief, business } }))).id;
}

interface Job {
  data: unknown;
  state: string;
  retry_limit: number;
  output: unknown;
}
const jobs = async (id?: string) =>
  JSON.parse(
    await sql(
      w.stack.owner,
      `select coalesce(json_agg(t order by t.created_on), '[]') from (
         select data, state, retry_limit, output, created_on from pgboss.job
         where data ? 'clientId'${id ? ` and data->>'clientId' = '${id}'` : ''}) t`,
    ),
  ) as Job[];

const literal = (value: unknown) => `$j$${JSON.stringify(value)}$j$::jsonb`;

const setJob = (id: string, state: string, output: unknown = null) =>
  sql(
    w.stack.owner,
    `update pgboss.job set state = '${state}', output = ${output === null ? 'null' : literal(output)},
       started_on = now(), completed_on = ${state === 'completed' || state === 'failed' ? 'now()' : 'null'}
     where data->>'clientId' = '${id}' and state < 'completed'`,
  );

const PAGE_TEXT = 'We bake   Sourdough bread for families in Vancouver.\nWe answer in English and French.';

async function addRun(id: string, output: unknown, websiteText = PAGE_TEXT) {
  const runId = randomUUID();
  await sql(
    w.stack.owner,
    `insert into agent_runs (id, client_id, agent, model, prompt_ref, input, output, status)
     values ('${runId}', '${id}', 'intake', 'm', 'intake.md@0', ${literal({ brief: {}, websiteText })}, ${literal(output)}, 'done')`,
  );
  return runId;
}

const suggest = (value: unknown, quote = 'We bake Sourdough bread') => ({ value, quote });
const view = (id: string, as: 'owner' | 'approver' | 'viewer' = 'approver') => page(w, `/clients/${id}`, as);
/** The page without scripts, which carry React's own copy of the data. */
const markup = (html: string) => html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
const hasButton = (html: string) => /<(button|input)\b[^>]*>(\s|<[^>]+>)*Read the website|value="Read the website"/i.test(markup(html));
const items = (html: string) => [...markup(html).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

// ---------------------------------------------------------------- the button
describe('criteria 1 and 6: queueing', () => {
  test.each(['approver', 'owner'] as const)('criterion 1: an %s queues one job and returns to the client page', async (as) => {
    const id = await client();
    const before = (await saved(w, id)).briefs;
    expect(hasButton((await view(id, as)).html)).toBe(true);
    const reply = await press(id, { as });
    expect(reply.status, reply.text).toBe(303);
    expect(new URL(reply.location, w.app.url).pathname).toBe(`/clients/${id}`);
    expect(await jobs(id)).toMatchObject([{ data: { clientId: id }, state: 'created', retry_limit: 0 }]);
    expect((await jobs(id))[0]!.data).toEqual({ clientId: id });
    expect((await saved(w, id)).briefs).toEqual(before);
  });

  test('criterion 6: pressing twice in sequence makes one job', async () => {
    const id = await client();
    expect((await press(id)).status).toBe(303);
    expect((await press(id)).status).toBe(303);
    await setJob(id, 'active');
    expect((await press(id)).status).toBe(303);
    expect(await jobs(id)).toHaveLength(1);
  });

  test('criterion 6: pressing many times at once makes one job', async () => {
    const id = await client();
    const replies = await Promise.all(Array.from({ length: 8 }, () => press(id)));
    expect(replies.map((r) => r.status)).toEqual(Array(8).fill(303));
    expect(await jobs(id)).toHaveLength(1);
  });

  test.each(['completed', 'failed'])('criterion 6: after a %s job, pressing again starts a new one', async (state) => {
    const id = await client();
    await press(id);
    await setJob(id, state, { status: 'model_error' });
    expect((await press(id)).status).toBe(303);
    expect((await jobs(id)).map((j) => j.state)).toEqual([state, 'created']);
  });
});

describe('criterion 12: refused requests queue nothing', () => {
  test.each([
    ['a missing Origin', { origin: null }, 403],
    ['a foreign Origin', { origin: 'https://evil.test' }, 403],
    ['a viewer', { as: 'viewer' as const }, 403],
    ['someone signed out', { as: null }, 401],
  ])('criterion 12: %s', async (_name, options, status) => {
    const id = await client();
    const reply = await press(id, options);
    expect(reply.status, reply.text).toBe(status);
    expect(await jobs(id)).toEqual([]);
  });

  test.each([randomUUID(), 'not-an-id', '1', "'%20or%201=1--"])('criterion 12: client id %s gets 404', async (id) => {
    // A real client first, so that a missing route cannot pass for a refusal.
    expect((await press(await client())).status).toBe(303);
    const before = (await jobs()).length;
    expect((await press(id)).status).toBe(404);
    expect(await jobs()).toHaveLength(before);
  });

  test('criterion 12: viewers see suggestions but no button', async () => {
    const id = await client();
    await addRun(id, { 'business.industry': suggest('SENTINELviewer') });
    const seen = await view(id, 'viewer');
    expect(seen.text).toContain('SENTINELviewer');
    expect(hasButton(seen.html)).toBe(false);
  });
});

// ---------------------------------------------------------------- suggestions
describe('criteria 2 to 5: what is shown', () => {
  test('criterion 2: each suggestion has its source and quote, apart from the staff answers', async () => {
    const id = await client();
    await addRun(id, {
      'business.industry': suggest('SENTINELindustry'),
      'brand.languages': suggest(['SENTINELenglish', 'SENTINELfrench'], 'English and French'),
    });
    const seen = await view(id);
    for (const part of ['SENTINELindustry', 'We bake Sourdough bread', 'SENTINELenglish', 'SENTINELfrench', 'English and French']) {
      expect(seen.text).toContain(part);
    }
    expect(seen.text.toLowerCase().split('website').length).toBeGreaterThan(2);
    const draft = /<h2[^>]*>Draft brief<\/h2>([\s\S]*?)<h2/.exec(markup(seen.html))?.[1] ?? '';
    expect(draft).not.toContain('SENTINELindustry');
  });

  test('criterion 2: HTML in a suggestion or quote is shown as plain text', async () => {
    const id = await client();
    const value = '<img src=x onerror=alert(1)>';
    const quote = '<script>alert("quote")</script>';
    await addRun(id, { 'business.industry': suggest(value, quote) }, `before ${quote} after`);
    const seen = await view(id);
    expect(seen.html).not.toContain(value);
    expect(seen.html).not.toContain(quote);
    expect(seen.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(seen.html).toContain('&lt;script&gt;alert(');
  });

  test('criterion 3: fields off the list and fields answered since the run are not shown', async () => {
    const id = await client({ business: { industry: 'Staff industry' } });
    await addRun(id, {
      'business.industry': suggest('SENTINELanswered'),
      'budget.monthly_ads_cents': suggest('SENTINELbudget'),
      'rules.banned_claims': suggest(['SENTINELclaim']),
      'measurement.conversion_tracking_checked': suggest('SENTINELtracking'),
      'brand.voice': suggest('SENTINELshown'),
    });
    const { text } = await view(id);
    expect(text).toContain('SENTINELshown');
    expect(text).not.toMatch(/SENTINEL(answered|budget|claim|tracking)/);
  });

  test('criterion 4: the quote must be in the page text, ignoring case and spacing', async () => {
    const id = await client();
    await addRun(id, {
      'business.industry': suggest('SENTINELspacing', 'WE  BAKE sourdough\nBREAD for families'),
      'brand.voice': suggest('SENTINELinvented', 'We bake wedding cakes'),
      'audience.0.who': suggest('SENTINELjoined', 'Vancouver families'),
    });
    const { text } = await view(id);
    expect(text).toContain('SENTINELspacing');
    expect(text).not.toMatch(/SENTINEL(invented|joined)/);
  });

  test('criterion 5: a missing answer with a suggestion stays listed and is marked', async () => {
    const id = await client();
    await addRun(id, { 'business.industry': suggest('Bakery') });
    const listed = items((await view(id)).html);
    expect(listed.find((item) => item.startsWith('business industry'))).toMatch(/suggestion to check/i);
    expect(listed.find((item) => item.startsWith('business what they sell'))).not.toMatch(/suggestion/i);
    expect(listed.some((item) => item.startsWith('goal outcome'))).toBe(true);
  });

  test('criterion 5: without a run the missing list comes from the brief alone', async () => {
    const listed = items((await view(await client())).html);
    expect(listed.some((item) => item.startsWith('business industry'))).toBe(true);
    expect(listed.join(' ')).not.toMatch(/suggestion/i);
  });
});

// ---------------------------------------------------------------- status
describe('criterion 7: the latest job', () => {
  test('criterion 7: waiting while queued or running, then finished', async () => {
    const id = await client();
    await press(id);
    expect((await view(id)).text).toMatch(/waiting/i);
    await setJob(id, 'active');
    expect((await view(id)).text).toMatch(/waiting/i);
    await setJob(id, 'completed', { status: 'done' });
    const { text } = await view(id);
    expect(text).toMatch(/finished/i);
    expect(text).not.toMatch(/waiting|failed/i);
  });

  test.each([
    ['website_unreachable', /unreachable|could not be reached/i],
    ['website_empty', /no readable text/i],
    ['not_set_up', /AI (is )?not set up/i],
    ['bad_provider', /AI provider setting (is )?wrong/i],
    ['too_long', /brief (is )?too long/i],
    ['cap_reached', /cap\b.{0,20}reached/i],
    ['kill_switch', /kill switch/i],
    ['model_error', /agent failed/i],
    ['timeout', /agent failed/i],
    ['bad_output', /agent failed/i],
  ])('criterion 7: %s shows a plain reason', async (status, reason) => {
    const id = await client();
    await press(id);
    await setJob(id, 'completed', { status });
    const { text } = await view(id);
    expect(text).toMatch(/failed/i);
    expect(text).toMatch(reason);
    if (status.includes('_')) expect(text).not.toContain(status);
  });

  test('criterion 7: a crashed job or an unknown status shows failed, never the job output', async () => {
    for (const [state, output] of [['failed', { message: 'SENTINELerror' }], ['completed', { status: 'SENTINELstatus' }]] as const) {
      const id = await client();
      await press(id);
      await setJob(id, state, output);
      const { text } = await view(id);
      expect(text).toMatch(/failed/i);
      expect(text).not.toContain('SENTINEL');
    }
  });

  test('criterion 7: only the latest job is shown', async () => {
    const id = await client();
    await press(id);
    await setJob(id, 'completed', { status: 'website_empty' });
    await press(id);
    const { text } = await view(id);
    expect(text).toMatch(/waiting/i);
    expect(text).not.toMatch(/no readable text/i);
  });

  test('criteria 7 and 12: when the queue does not answer, the page works and the button gets 503', async () => {
    const id = await client();
    await addRun(id, { 'business.industry': suggest('SENTINELstill') });
    const port = await listen(() => {});
    const app = await staffApp(w.stack, w.provider.issuer, { [KEY]: '', QUEUE_DATABASE_URL: secretUrl(port) });
    const reply = await press(id, { app });
    expect(reply.status, reply.text).toBe(503);
    expect(reply.text).not.toMatch(/sentinel|postgres:/i);
    const response = await fetch(`${new URL(app.url).origin}/clients/${id}`, {
      headers: { cookie: `rmp_session=${w.staff.approver.token}` },
      signal: AbortSignal.timeout(20_000),
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('SENTINELstill');
    expect(html).not.toMatch(/sentinelpw|sentineluser/i);
    expect(await jobs(id)).toEqual([]);
  }, 60_000);
});

test('criterion 13: another client’s suggestions, status and brief never appear', async () => {
  const mine = await client();
  const theirs = await client({ business: { what_they_sell: 'SENTINELtheirbrief' } });
  const theirRun = await addRun(theirs, { 'business.industry': suggest('SENTINELtheirs', 'SENTINELquote') }, 'SENTINELquote');
  await press(theirs);
  await setJob(theirs, 'completed', { status: 'cap_reached' });

  let { text } = await view(mine);
  expect(text).not.toContain('SENTINEL');
  expect(text).not.toMatch(/cap\b.{0,20}reached/i);

  expect((await press(mine)).status).toBe(303);
  await sql(w.stack.owner, `update pgboss.job set data = data || ${literal({ runId: theirRun })} where data->>'clientId' = '${mine}'`);
  await setJob(mine, 'completed', { status: 'done', runId: theirRun });
  text = (await view(mine)).text;
  expect(text).not.toContain('SENTINEL');
});

// ---------------------------------------------------------------- worker
describe('the worker', () => {
  const finished = async (id: string) => {
    await until('the job to finish', 60_000, async () => (await jobs(id)).some((j) => j.state === 'completed' || j.state === 'failed'));
    return (await jobs(id))[0]!;
  };
  const rows = (id: string) => sql(w.stack.owner, `select count(*) from agent_runs where client_id = '${id}'`);
  const clear = () => sql(w.stack.owner, `delete from pgboss.job where data ? 'clientId'`);

  test.each([
    ['criterion 16: without a key the job ends not_set_up', '', false, 'not_set_up'],
    ['criterion 11: with the kill switch on the job ends kill_switch', 'SENTINELkey', true, 'kill_switch'],
    ['criterion 8: a loopback website ends website_unreachable', 'SENTINELkey', false, 'website_unreachable'],
  ])('%s', async (_name, key, killSwitch, status) => {
    await clear();
    const id = await client({ audience: [{ who: 'SENTINELbriefword' }] });
    if (killSwitch) await sql(w.stack.owner, `update clients set kill_switch = true where id = '${id}'`);
    expect((await press(id)).status).toBe(303);
    await withWorker(key, async (output) => {
      const job = await finished(id);
      // Criterion 14: the job holds the id and a status code, nothing else.
      expect(job).toMatchObject({ state: 'completed', retry_limit: 0 });
      expect(job.data).toEqual({ clientId: id });
      expect(job.output).toEqual({ status });
      expect(output()).not.toContain('SENTINEL');
    });
    expect(await rows(id)).toBe('0');
    expect((await view(id)).text).toMatch(/failed/i);
  }, 120_000);
});
