// Shared by the P-008 tests: seeded approved plans, and a fake model that answers by agent.
//
// The agent behind a call is read from its output schema, which the spec fixes: the critic's holds
// `problems`, the email writer's `subject`, the blog writer's `title`, and the post writer's neither.
/* eslint-disable @typescript-eslint/no-explicit-any -- drafts, inputs and broken briefs have no fixed shape here */
import type { Config } from '../../src/agents/config';
import { writeSlot } from '../../src/agents/content';
import type { Model } from '../../src/agents/model';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { brief, day, plan, slot, TZ, type Db, type Status } from './P-006-helpers';

export { brief, database, day, strings, unknownId, TZ, type Db } from './P-006-helpers';

export type Channel = 'facebook' | 'instagram' | 'blog' | 'email' | 'meta_ads';
export type Writer = 'post' | 'blog' | 'email';
export type Agent = Writer | 'critic';

export const WRITER_OF = { facebook: 'post', instagram: 'post', blog: 'blog', email: 'email' } as const;
export type Written = keyof typeof WRITER_OF;

export const item = (channel: Channel, date = day(5), over: Record<string, any> = {}) => ({ ...slot(date, channel), ...over });

export interface Seed {
  calendar?: ReturnType<typeof item>[];
  brief?: Record<string, any>;
  timezone?: string;
  campaign?: Status;
  plan?: 'proposed' | 'approved' | 'rejected' | 'replaced';
  client?: { kill_switch?: boolean; monthly_llm_cap_cents?: number };
  planOver?: Record<string, any>;
}

export async function seed(db: Db, options: Seed = {}) {
  const { timezone = TZ, campaign = 'active', plan: status = 'approved', client } = options;
  const { id: clientId } = await db.owner.clients.create({ data: { name: 'C', timezone, currency: 'CAD', ...client } });
  const { id: briefId } = await db.owner.client_briefs.create({
    data: {
      client_id: clientId,
      version: 1,
      data: options.brief ?? brief(),
      confirmed_by: db.approver,
      confirmed_at: new Date(),
    },
  });
  const { id: campaignId } = await db.owner.campaigns.create({
    data: { client_id: clientId, brief_id: briefId, name: 'Spring', status: campaign },
  });
  const calendar = options.calendar ?? [item('facebook')];
  const { id: planId } = await db.owner.campaign_plans.create({
    data: { client_id: clientId, campaign_id: campaignId, version: 1, data: plan({ calendar, ...options.planOver }) },
  });
  const decide = (to: 'approved' | 'rejected' | 'replaced') =>
    db.owner.campaign_plans.update({ where: { id: planId }, data: { status: to, decided_by: db.approver } });
  if (status === 'replaced') await decide('approved');
  if (status !== 'proposed') await decide(status);
  return { clientId, campaignId, planId, briefId };
}

export type Ids = Awaited<ReturnType<typeof seed>>;

export const asset = (db: Db, ids: Ids, title: string, body: string | null, minutesAgo = 0, kind = 'past_post') =>
  db.owner.client_assets.create({
    data: { client_id: ids.clientId, kind, title, body, created_at: new Date(Date.now() - minutesAgo * 60_000) },
  });

export const items = (db: Db, ids: Ids) => db.owner.content_items.findMany({ where: { client_id: ids.clientId } });
export const versions = (db: Db, ids: Ids) => db.owner.content_versions.findMany({ where: { client_id: ids.clientId } });
export const runs = (db: Db, ids: Ids) =>
  db.owner.agent_runs.findMany({ where: { client_id: ids.clientId }, orderBy: { created_at: 'asc' } });

export async function saved(db: Db, ids: Ids) {
  const rows = await versions(db, ids);
  if (rows.length !== 1) throw new Error(`expected one version, found ${rows.length}`);
  const row = rows[0]!;
  return { body: row.body as any, results: row.check_results as { problems: string[]; critic: any }, version: row.version };
}

// ---------------------------------------------------------------- drafts that pass every check
export const post = (over: Record<string, any> = {}) => ({
  text: 'Fresh sourdough every morning. Order a box.',
  hashtags: ['#bread'],
  image_idea: 'Loaves cooling on a rack',
  facts: [] as { claim: string; quote: string }[],
  needs_from_client: [] as string[],
  ...over,
});
export const blog = (over: Record<string, any> = {}) => ({
  title: 'The morning bake',
  summary: 'How our bread is made.',
  body: '## Early start\n\nWe bake sourdough each morning.',
  image_idea: 'The oven at dawn',
  facts: [] as { claim: string; quote: string }[],
  needs_from_client: [] as string[],
  ...over,
});
export const email = (over: Record<string, any> = {}) => ({
  subject: 'This week at the bakery',
  preview_text: 'Fresh loaves are waiting.',
  body: 'We bake sourdough each morning.',
  button_label: 'Order a box',
  facts: [] as { claim: string; quote: string }[],
  needs_from_client: [] as string[],
  ...over,
});
export const good = { post, blog, email };

// ---------------------------------------------------------------- model
export interface Call {
  agent: Agent;
  model: string;
  system: string;
  schema: any;
  maxOutputTokens: number;
  text: string;
  input: any;
}

export type Answer = object | Error | 'hang';

export interface Script {
  /** One answer per call to the writer; the last is repeated. */
  writer?: Answer[];
  critic?: Answer[];
  before?: (agent: Agent) => Promise<void> | void;
}

const agentOf = (schema: any): Agent => {
  const fields = schema.properties ?? {};
  if (fields.problems) return 'critic';
  if (fields.subject) return 'email';
  return fields.title ? 'blog' : 'post';
};

export function model(script: Script = {}) {
  const calls: Call[] = [];
  let written = 0;
  let judged = 0;
  const fake: Model = async (call) => {
    const agent = agentOf(call.schema);
    const data = /<data>\n([\s\S]*?)\n<\/data>/.exec(call.messages[0]!.content);
    calls.push({
      agent,
      model: call.model,
      system: call.system,
      schema: call.schema,
      maxOutputTokens: call.maxOutputTokens,
      text: call.messages.map((m) => m.content).join('\n'),
      input: data ? JSON.parse(data[1]!) : undefined,
    });
    await script.before?.(agent);
    const list = agent === 'critic' ? script.critic : script.writer;
    const n = agent === 'critic' ? judged++ : written++;
    const answer: Answer = list?.[Math.min(n, list.length - 1)] ?? (agent === 'critic' ? { problems: [] } : good[agent]());
    if (answer === 'hang') return new Promise<never>(() => {});
    if (answer instanceof Error) throw answer;
    return { text: JSON.stringify(answer), inputTokens: 1000, outputTokens: 100 };
  };
  return Object.assign(fake, {
    calls,
    agents: () => calls.map((c) => c.agent),
    writers: () => calls.filter((c) => c.agent !== 'critic'),
    critics: () => calls.filter((c) => c.agent === 'critic'),
  });
}

export type Fake = ReturnType<typeof model>;

export interface Options {
  slot?: number;
  as?: PrismaClient;
  problem?: 'not_set_up' | 'bad_provider';
  config?: Config;
  now?: Date;
}

export async function write(
  db: Db,
  ids: { clientId: string; planId: string },
  fake: Fake = model(),
  { slot: index = 0, as, problem, config, now }: Options = {},
): Promise<{ status: string }> {
  const deps = { db: as ?? db.agent, model: fake, problem, ...(config ? { config } : {}), ...(now ? { now } : {}) };
  return writeSlot(deps, { clientId: ids.clientId, planId: ids.planId, slot: index });
}
