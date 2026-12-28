// Shared by the P-006 tests: a throwaway database, seeded clients, and a fake model that answers by agent.
//
// Strategists run in parallel, so replies cannot be a queue. The agent behind a call is read from its
// output schema, which the spec fixes: the lead's is the campaign plan, the critic's holds `problems`,
// and a channel strategist's holds `use` and a channel list with only its own channels.
/* eslint-disable @typescript-eslint/no-explicit-any -- schemas, inputs and broken plans have no fixed shape here */
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { runPlanning } from '../../src/agents/planning';
import type { Config } from '../../src/agents/config';
import type { Model } from '../../src/agents/model';
import { PrismaClient } from '../../src/generated/prisma/client';
import { cleanEnv, createDb, dropDb, run } from './P-001-helpers';

export type Agent = 'content' | 'email' | 'ads' | 'lead' | 'critic';
export type Status = 'planning' | 'active' | 'paused' | 'done';

// ---------------------------------------------------------------- database
export interface Db {
  owner: PrismaClient;
  /** Connected as rmp_agent. */
  agent: PrismaClient;
  agent2: PrismaClient;
  approver: string;
  drop: () => Promise<void>;
}

export async function database(label: string): Promise<Db> {
  const created = await createDb(label);
  const migrated = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: created.url }));
  if (migrated.code !== 0) throw new Error(migrated.output);
  const connect = (options?: string) =>
    new PrismaClient({ adapter: new PrismaPg({ connectionString: created.url, ...(options ? { options } : {}) }) });
  const owner = connect();
  const agent = connect('-c role=rmp_agent');
  const agent2 = connect('-c role=rmp_agent');
  const { id: approver } = await owner.users.create({ data: { email: 'a@redot.test', name: 'A', role: 'approver' } });
  return {
    owner,
    agent,
    agent2,
    approver,
    drop: async () => {
      await Promise.all([owner, agent, agent2].map((c) => c.$disconnect()));
      await dropDb(created.name);
    },
  };
}

// ---------------------------------------------------------------- dates
export const todayIn = (timezone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const TZ = 'America/Vancouver';
export const TODAY = todayIn(TZ);
/** Days from the client's today. */
export const day = (n: number) => addDays(TODAY, n);
/** The first Monday at least a week ahead. */
export const MONDAY = (() => {
  let date = day(7);
  while (new Date(`${date}T00:00:00Z`).getUTCDay() !== 1) date = addDays(date, 1);
  return date;
})();

// ---------------------------------------------------------------- seeds
export function brief(over: Record<string, any> = {}): Record<string, any> {
  const base: Record<string, any> = {
    business: { what_they_sell: 'Sourdough bread', industry: 'Bakery', markets: ['Vancouver'], website: 'https://bakery.test' },
    goal: { outcome: 'sales', metric: 'Orders per week', deadline: day(200) },
    audience: [{ who: 'Local families', problem: 'No fresh bread nearby' }],
    offers: [{ name: 'Weekly box', details: 'Three loaves' }],
    budget: { currency: 'CAD', monthly_ads_cents: 50_000 },
    brand: { voice: 'Warm', avoid: ['Slang'] },
    channels: { available: ['facebook', 'blog'] },
    measurement: { conversion_tracking_checked: false },
    rules: { banned_claims: ['Cures anything'], regulated_industry: false },
    capacity: { approvals_per_week: 3 },
  };
  for (const [key, value] of Object.entries(over)) {
    base[key] = Array.isArray(value) || typeof value !== 'object' || value === null ? value : { ...base[key], ...value };
  }
  return base;
}

/** A brief in which paid ads are allowed, once a spending limit is set. */
export const adsBrief = (over: Record<string, any> = {}) =>
  brief({
    channels: { available: ['facebook', 'meta_ads'] },
    measurement: { conversion_tracking_checked: true },
    ...over,
  });

export interface Seed {
  brief?: Record<string, any>;
  timezone?: string;
  confirmed?: boolean;
  status?: Status;
  limit?: { daily: number; monthly: number; platform?: string };
  client?: { kill_switch?: boolean; monthly_llm_cap_cents?: number; max_emails_per_week?: number };
}

export async function seed(db: Db, options: Seed = {}) {
  const { timezone = TZ, confirmed = true, status = 'planning', limit, client } = options;
  const { id: clientId } = await db.owner.clients.create({ data: { name: 'C', timezone, currency: 'CAD', ...client } });
  const { id: briefId } = await db.owner.client_briefs.create({
    data: {
      client_id: clientId,
      version: 1,
      data: options.brief ?? brief(),
      ...(confirmed ? { confirmed_by: db.approver, confirmed_at: new Date() } : {}),
    },
  });
  const { id: campaignId } = await db.owner.campaigns.create({
    data: { client_id: clientId, brief_id: briefId, name: 'Spring', status },
  });
  if (limit) {
    await db.owner.spend_limits.create({
      data: {
        client_id: clientId,
        platform: limit.platform ?? 'meta',
        daily_cents: limit.daily,
        monthly_cents: limit.monthly,
        set_by: db.approver,
      },
    });
  }
  return { clientId, campaignId };
}

export type Ids = Awaited<ReturnType<typeof seed>>;

export const plans = (db: Db, ids: Ids) =>
  db.owner.campaign_plans.findMany({ where: { campaign_id: ids.campaignId }, orderBy: { version: 'asc' } });
export const runs = (db: Db, ids: Ids) =>
  db.owner.agent_runs.findMany({ where: { client_id: ids.clientId }, orderBy: { created_at: 'asc' } });

export async function oldPlan(db: Db, ids: Ids, status: 'proposed' | 'approved' | 'rejected', data: object, note?: string) {
  const version = (await plans(db, ids)).length + 1;
  const { id } = await db.owner.campaign_plans.create({
    data: { client_id: ids.clientId, campaign_id: ids.campaignId, version, data },
  });
  if (status !== 'proposed') {
    await db.owner.campaign_plans.update({ where: { id }, data: { status, decided_by: db.approver, note } });
  }
}

// ---------------------------------------------------------------- plans and proposals
export const slot = (date: string, channel: string, theme = 'Fresh bread') => ({
  date,
  channel,
  theme,
  format: 'post',
  idea: 'Show the morning bake',
  call_to_action: 'Order a box',
});
/** A plan that passes every check for `brief()`. */
export function plan(over: Record<string, any> = {}): Record<string, any> {
  return {
    summary: 'A month about fresh bread.',
    starts_on: day(3),
    ends_on: day(33),
    target: { metric: 'Orders per week', low: 5, high: 10, reasoning: 'No history, so this is a test.', confidence: 'low' },
    themes: [{ name: 'Fresh bread', message: 'Baked today', audience: 'Local families', why: 'They want it' }],
    channels: [
      { channel: 'facebook', role: 'Reach', ads_cents: 0, metric: 'Orders' },
      { channel: 'blog', role: 'Search', ads_cents: 0, metric: 'Visits' },
    ],
    channels_left_out: [],
    total_ads_cents: 0,
    calendar: [slot(day(5), 'facebook'), slot(day(12), 'blog')],
    evidence: [{ claim: 'Families buy at weekends', basis: 'assumption' }],
    risks: ['Little history'],
    stop_or_change_if: [{ check_on: day(17), condition: 'No orders', then: 'Change the offer' }],
    ...over,
  };
}

/** A plan for `adsBrief()` that spends `cents`. */
export const adsPlan = (cents: number, over: Record<string, any> = {}) =>
  plan({
    channels: [
      { channel: 'facebook', role: 'Reach', ads_cents: 0, metric: 'Orders' },
      { channel: 'meta_ads', role: 'Sales', ads_cents: cents, metric: 'Orders' },
    ],
    total_ads_cents: cents,
    calendar: [slot(day(5), 'facebook'), slot(day(12), 'meta_ads')],
    ...over,
  });

const CHANNELS = ['facebook', 'instagram', 'blog', 'email', 'meta_ads'];

/** Every channel named by an enum or const anywhere in a schema. */
export function channelsIn(schema: unknown): string[] {
  const found = new Set<string>();
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    for (const value of [...(Array.isArray(node.enum) ? node.enum : []), node.const]) {
      if (CHANNELS.includes(value)) found.add(value);
    }
    Object.values(node).forEach(walk);
  };
  walk(schema);
  return [...found].sort();
}

export function agentOf(schema: any): Agent {
  if (schema.properties?.stop_or_change_if) return 'lead';
  if (schema.properties?.problems) return 'critic';
  const channels = channelsIn(schema);
  if (channels.includes('meta_ads')) return 'ads';
  return channels.includes('email') ? 'email' : 'content';
}

/** The smallest value a schema accepts. */
function smallest(node: any, root: any): any {
  if (node.$ref) return smallest(node.$ref.split('/').slice(1).reduce((at: any, key: string) => at[key], root), root);
  if ('const' in node) return node.const;
  if (node.enum) return node.enum[0];
  if (node.anyOf || node.oneOf) return smallest((node.anyOf ?? node.oneOf)[0], root);
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  if (type === 'object' || node.properties) {
    return Object.fromEntries((node.required ?? []).map((key: string) => [key, smallest(node.properties[key], root)]));
  }
  if (type === 'array') return Array.from({ length: node.minItems ?? 0 }, () => smallest(node.items, root));
  if (type === 'boolean') return false;
  if (type === 'integer' || type === 'number') return node.minimum ?? 0;
  if (type === 'null') return null;
  return 'x'.repeat(node.minLength ?? 1);
}

// ---------------------------------------------------------------- model
export interface Call {
  agent: Agent;
  system: string;
  schema: any;
  model: string;
  maxOutputTokens: number;
  text: string;
  input: any;
}

/** A value to send as JSON, an Error to throw, or 'hang'. */
export type Answer = object | Error | 'hang';

export interface Script {
  /** One answer per call to that agent; the last is repeated. */
  lead?: Answer[];
  critic?: Answer[];
  content?: Answer[];
  email?: Answer[];
  ads?: Answer[];
  /** Runs before each reply. */
  before?: (agent: Agent) => Promise<void> | void;
}

export function model(script: Script = {}) {
  const calls: Call[] = [];
  const used: Partial<Record<Agent, number>> = {};
  const fake: Model = async (call) => {
    const agent = agentOf(call.schema);
    const text = call.messages.map((m) => m.content).join('\n');
    const data = /<data>\n([\s\S]*?)\n<\/data>/.exec(call.messages[0]!.content);
    calls.push({
      agent,
      system: call.system,
      schema: call.schema,
      model: call.model,
      maxOutputTokens: call.maxOutputTokens,
      text,
      input: data ? JSON.parse(data[1]!) : undefined,
    });
    await script.before?.(agent);
    const n = used[agent] ?? 0;
    used[agent] = n + 1;
    const list = script[agent];
    const answer: Answer =
      list?.[Math.min(n, list.length - 1)] ??
      (agent === 'lead'
        ? plan()
        : agent === 'critic'
          ? { problems: [] }
          : { ...(smallest(call.schema, call.schema) as object), why: `WHY-${agent}` });
    if (answer === 'hang') return new Promise<never>(() => {});
    if (answer instanceof Error) throw answer;
    return { text: JSON.stringify(answer), inputTokens: 1000, outputTokens: 100 };
  };
  return Object.assign(fake, {
    calls,
    of: (agent: Agent) => calls.filter((c) => c.agent === agent),
    agents: () => calls.map((c) => c.agent),
  });
}

export type Fake = ReturnType<typeof model>;

interface Options {
  as?: PrismaClient;
  problem?: 'not_set_up' | 'bad_provider';
  config?: Config;
}

export async function planning(db: Db, ids: Ids, fake: Fake = model(), { as, problem, config }: Options = {}) {
  const deps = { db: as ?? db.agent, model: fake, problem, ...(config ? { config } : {}) };
  return (await runPlanning(deps, ids)) as { status: string };
}

/** Every string in a value, keys excluded. */
export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

/** What the second lead call was told that neither the first call nor the plan held. */
export function problemsTold(fake: Fake, sent: object): string {
  const [first, second] = fake.of('lead');
  const known = new Set([...strings(first!.input), ...strings(sent)]);
  return strings(second!.input)
    .filter((s) => !known.has(s))
    .join('\n');
}

export const unknownId = () => randomUUID();
