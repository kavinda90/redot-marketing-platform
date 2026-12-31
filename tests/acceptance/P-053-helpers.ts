// Shared by the P-053 tests: seeded clients, the two plain form posts, what the pages show and what is stored.
//
// The spec fixes the routes and their fields but not the queue's name, so jobs are found by the
// `campaignId` in their data.
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { cleanEnv, kill, sql, start, until } from './P-001-helpers';
import { page } from './P-003-helpers';
import { plan, seed, type Ids, type Seed } from './P-006-helpers';
import { addPlan, decideInDb, type Env, type Planned } from './P-007-helpers';
import type { App } from './P-033-helpers';

export const KEY = 'MARKETING_ANTHROPIC_API_KEY';
export type Role = 'owner' | 'approver' | 'viewer';

export const WAITING = 'Planning is waiting to start. Reload this page to see the result.';
export const RUNNING = 'Planning is running. It can take several minutes. Reload this page to see the result.';
export const FINISHED = 'Planning has finished. Reload this page to see the plan.';
export const UNKNOWN = 'The planning status is unknown, because the job queue did not answer.';
export const NEXT = 'The next version starts when an approver or owner asks for it.';
export const NOT_STARTED = 'Planning has not started yet.';
export const COST = "Planning takes several minutes and uses the client's monthly AI budget.";
export const failed = (reason: string) => `Planning failed: ${reason}.`;

// ---------------------------------------------------------------- seeds
/** A client with a confirmed, complete brief and no campaign. */
export async function fresh(env: Env, options: Seed = {}) {
  const { clientId, campaignId } = await seed(env.db, options);
  const { brief_id } = await env.db.owner.campaigns.findUniqueOrThrow({ where: { id: campaignId } });
  await env.db.owner.campaigns.delete({ where: { id: campaignId } });
  return { clientId, briefId: brief_id };
}

/** A campaign whose newest plan, version 1, was sent back. */
export async function sentBack(env: Env, options: Seed = {}, note = 'Spend less', data: object = plan()): Promise<Planned> {
  const p = await addPlan(env, await seed(env.db, options), data);
  await decideInDb(env, p.planId, 'rejected', note);
  return p;
}

// ---------------------------------------------------------------- the form posts
export interface Post {
  as?: Role | null;
  origin?: string | null;
  app?: App;
  length?: 'omit';
}

export interface Reply {
  status: number;
  path: string;
  text: string;
  ms: number;
}

export function send(env: Env, path: string, body: string | Record<string, string>, options: Post = {}): Promise<Reply> {
  const { w } = env;
  const { as = 'approver', app = w.app, origin = new URL(app.url).origin, length } = options;
  const data = Buffer.from(typeof body === 'string' ? body : new URLSearchParams(body).toString());
  const headers: Record<string, string | number> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (as) headers.cookie = `rmp_session=${w.staff[as].token}`;
  if (origin !== null) headers.origin = origin;
  if (length === 'omit') headers['transfer-encoding'] = 'chunked';
  else headers['content-length'] = data.length;
  const began = Date.now();
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port: app.port, path, method: 'POST', headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        answered = true;
        const location = res.headers.location;
        resolve({
          status: res.statusCode!,
          path: location ? new URL(location, app.url).pathname : '',
          text: text.replace(/&#39;|&#x27;/g, "'"),
          ms: Date.now() - began,
        });
      });
    });
    req.setTimeout(20_000, () => req.destroy(new Error(`${path} did not answer within 20 s`)));
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end(data);
  });
}

export const startPath = (clientId: string) => `/api/clients/${clientId}/campaigns`;
export const againPath = (c: Ids) => `/api/clients/${c.clientId}/campaigns/${c.campaignId}/plan`;

export const startPlanning = (env: Env, clientId: string, id: string = randomUUID(), options: Post = {}) =>
  send(env, startPath(clientId), { request: id }, options);
export const planAgain = (env: Env, c: Ids, version: number, id: string = randomUUID(), options: Post = {}) =>
  send(env, againPath(c), { request: id, version: String(version) }, options);

// ---------------------------------------------------------------- pages
export async function view(env: Env, path: string, as: Role = 'approver') {
  const got = await page(env.w, path, as);
  const main = /<main\b[\s\S]*<\/main>/i.exec(got.html.replace(/<script\b[\s\S]*?<\/script>/gi, ''))?.[0] ?? '';
  const text = main
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ');
  const buttons = [...main.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map((m) => m[1]!.replace(/<[^>]+>/g, '').trim());
  const planning = buttons.filter((b) => b === 'Start planning' || b === 'Plan again');
  return { status: got.status, text, main, buttons, planning };
}

/** Where the form holding this button posts to, and its hidden fields. */
export async function form(env: Env, path: string, button: 'Start planning' | 'Plan again', as: Role = 'approver') {
  const { main, text } = await view(env, path, as);
  const found = [...main.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].find((m) =>
    new RegExp(`<button\\b[^>]*>\\s*${button}\\s*</button>`).test(m[2]!),
  );
  if (!found) throw new Error(`no "${button}" form on ${path}. The page says: ${text}`);
  const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(tag)?.[1] ?? '';
  const fields = Object.fromEntries(
    [...found[2]!.matchAll(/<input\b[^>]*>/gi)]
      .filter((m) => attribute(m[0], 'name') && !attribute(m[0], 'name').startsWith('$'))
      .map((m) => [attribute(m[0], 'name'), attribute(m[0], 'value')]),
  );
  return { action: attribute(found[1]!, 'action'), method: attribute(found[1]!, 'method').toLowerCase(), fields };
}

// ---------------------------------------------------------------- what is stored
export interface Job {
  id: string;
  data: { clientId: string; campaignId: string };
  state: string;
  output: unknown;
  retry_limit: number;
  retry_count: number;
  expire_seconds: number;
}

const rows = async <T>(env: Env, query: string) =>
  JSON.parse(await sql(env.w.stack.owner, `select coalesce(json_agg(t), '[]') from (${query}) t`)) as T[];

/** The jobs of one client, oldest first. */
export const jobs = (env: Env, clientId: string) =>
  rows<Job>(env, `select * from pgboss.job where data ? 'campaignId' and data->>'clientId' = '${clientId}' order by created_on`);

export const campaigns = (env: Env, clientId: string) =>
  env.db.owner.campaigns.findMany({ where: { client_id: clientId }, orderBy: { created_at: 'asc' } });

export const requested = (env: Env, clientId: string) =>
  env.db.owner.audit_log.findMany({ where: { client_id: clientId, event: 'campaign.planning_requested' }, orderBy: { id: 'asc' } });

/** Everything a press could write, for any client. */
export const totals = (env: Env) =>
  sql(
    env.w.stack.owner,
    `select concat_ws(' ', (select count(*) from campaigns), (select count(*) from pgboss.job where data ? 'campaignId'),
       (select count(*) from audit_log where event = 'campaign.planning_requested'),
       (select count(*) from agent_runs), (select count(*) from actions))`,
  );

/** Leaves a campaign's unfinished job as the worker would. */
export const setJob = (env: Env, campaignId: string, state: 'active' | 'completed' | 'failed', output: unknown = null) =>
  sql(
    env.w.stack.owner,
    `update pgboss.job set state = '${state}',
       output = ${output === null ? 'null' : `$j$${JSON.stringify(output)}$j$::jsonb`},
       started_on = now(), completed_on = ${state === 'active' ? 'null' : 'now()'}
     where data->>'campaignId' = '${campaignId}' and state < 'completed'`,
  );

// ---------------------------------------------------------------- worker
const FAKE_FETCH = fileURLToPath(new URL('./P-053-fake-fetch.mjs', import.meta.url));

/** The real worker, with every fetch answered by P-053-fake-fetch.mjs. Nothing can reach a provider. */
export async function withWorker(env: Env, extra: Record<string, string>, work: (output: () => string) => Promise<void>) {
  const proc = start(
    'node',
    ['--import', 'tsx', '--import', FAKE_FETCH, 'src/worker/index.ts'],
    cleanEnv({ ...env.w.stack.env, [KEY]: '', ...extra }),
  );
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
