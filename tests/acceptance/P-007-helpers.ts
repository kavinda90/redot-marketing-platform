// Shared by the P-007 tests: the built app, seeded campaigns and plans, the decision request and what the database holds.
// Plans with objections are made by runPlanning with the fake model, so that a change to planning.ts is caught.
import { request } from 'node:http';
import { PrismaPg } from '@prisma/adapter-pg';
import { expect } from 'vitest';
import { PrismaClient } from '../../src/generated/prisma/client';
import { sql, start, until, cleanEnv } from './P-001-helpers';
import { closeWorld, world, type Send, type World } from './P-003-helpers';
import { model, plan, planning, seed, type Db, type Ids, type Script, type Seed } from './P-006-helpers';

export interface Env {
  w: World;
  db: Db;
}

export async function environment(label: string): Promise<Env> {
  const w = await world(label);
  const connect = (url: string) => new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const owner = connect(w.stack.owner);
  const agent = connect(w.stack.urls.agent);
  const db: Db = {
    owner,
    agent,
    agent2: agent,
    approver: w.staff.approver.person.id,
    drop: async () => {
      await Promise.all([owner.$disconnect(), agent.$disconnect()]);
    },
  };
  return { w, db };
}

export async function closeEnvironment(env?: Env) {
  await env?.db.drop();
  await closeWorld(env?.w);
}

// ---------------------------------------------------------------- seeds
export type Planned = Ids & { planId: string };

export async function addPlan(env: Env, ids: Ids, data: unknown = plan(), version = 1): Promise<Planned> {
  const { id } = await env.db.owner.campaign_plans.create({
    data: { client_id: ids.clientId, campaign_id: ids.campaignId, version, data: data as object },
  });
  return { ...ids, planId: id };
}

/** A new client with one campaign and one proposed plan. */
export async function planned(env: Env, data: unknown = plan(), options: Seed = {}): Promise<Planned> {
  return addPlan(env, await seed(env.db, options), data);
}

/** Decides a plan straight in the database, as the approver. */
export const decideInDb = (env: Env, planId: string, status: 'approved' | 'rejected' | 'replaced', note?: string) =>
  env.db.owner.campaign_plans.update({ where: { id: planId }, data: { status, decided_by: env.db.approver, note } });

/** One run of runPlanning that saves a plan, returned with its id. */
export async function generate(env: Env, ids: Ids, script: Script = {}): Promise<Planned> {
  expect(await planning(env.db, ids, model(script))).toEqual({ status: 'done' });
  const newest = await env.db.owner.campaign_plans.findFirstOrThrow({
    where: { campaign_id: ids.campaignId },
    orderBy: { version: 'desc' },
  });
  return { ...ids, planId: newest.id };
}

export const objection = (problem: string, brief_section = 'budget') => ({ problem, brief_section });
export const objections = (...list: ReturnType<typeof objection>[]) => ({ problems: list });

export const planPath = (p: Ids) => `/clients/${p.clientId}/campaigns/${p.campaignId}`;

// ---------------------------------------------------------------- the decision request
export interface Reply {
  status: number;
  json: { state?: string; alreadySaved?: boolean; message?: string; fields?: Record<string, string> };
  text: string;
  ms: number;
}

/** POST /api/clients/<id>/plans/<planId>/decision with exactly these bytes. */
export function decide(env: Env, clientId: string, planId: string, body: unknown, options: Send = {}): Promise<Reply> {
  const { w } = env;
  const { as = 'approver', origin = w.origin, length } = options;
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const headers: Record<string, string | number> = { 'content-type': 'application/json' };
  if (as) headers.cookie = `rmp_session=${w.staff[as].token}`;
  if (origin !== null) headers.origin = origin;
  if (length === 'omit') headers['transfer-encoding'] = 'chunked';
  else headers['content-length'] = length ?? data.length;
  const began = Date.now();
  const path = `/api/clients/${clientId}/plans/${planId}/decision`;
  // agent: false gives each request its own connection: a refused half-sent body would break the next request on a shared one.
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port: w.app.port, path, method: 'POST', headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        answered = true;
        let json = {};
        try {
          json = JSON.parse(text);
        } catch {
          // the status is checked by the caller
        }
        resolve({ status: res.statusCode!, json, text, ms: Date.now() - began });
      });
    });
    req.setTimeout(20_000, () => req.destroy(new Error('the decision route did not answer within 20 s')));
    // The app may refuse and close before the whole body is written.
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end(data);
  });
}

// ---------------------------------------------------------------- what is stored
export async function stored(env: Env, p: Planned) {
  const row = await env.db.owner.campaign_plans.findUniqueOrThrow({ where: { id: p.planId } });
  const campaign = await env.db.owner.campaigns.findUniqueOrThrow({ where: { id: p.campaignId } });
  const audit = await env.db.owner.audit_log.findMany({ where: { subject: p.planId }, orderBy: { id: 'asc' } });
  return {
    plan: row.status,
    campaign: campaign.status,
    by: row.decided_by,
    at: row.decided_at,
    note: row.note,
    audit: audit.map((a) => a.event),
  };
}

export const UNTOUCHED = { plan: 'proposed', campaign: 'planning', by: null, at: null, note: null, audit: [] };

/** Runs `body` while another session holds this lock. */
export async function whileLocked(env: Env, lock: string, body: () => Promise<void>) {
  const tag = `p007lock${Math.random().toString(36).slice(2, 10)}`;
  const holder = start('psql', [env.w.stack.owner, '-XAtq', '-c', `begin; ${lock}; select pg_sleep(60) as ${tag}; commit;`], cleanEnv());
  const running = `select count(*) from pg_stat_activity where query like '%${tag}%' and wait_event = 'PgSleep' and pid <> pg_backend_pid()`;
  await until('the lock to be held', 10_000, async () => (await sql(env.w.stack.owner, running)) !== '0');
  try {
    await body();
  } finally {
    await sql(
      env.w.stack.owner,
      `select pg_terminate_backend(pid) from pg_stat_activity where query like '%${tag}%' and pid <> pg_backend_pid()`,
    );
    await holder.exited;
  }
}
