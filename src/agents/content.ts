// From one calendar slot of an approved plan to one saved draft: the channel's writer, the checks, the critic and one rewrite.
import { createHash } from 'node:crypto';
import briefSchema from '../../schemas/client-brief.schema.json';
import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { isComplete } from '../clients/brief';
import type { Config } from './config';
import { draftProblems, type Draft, type DraftChannel } from './content-checks';
import type { Model } from './model';
import { withoutEmails } from './planning';
import type { agentProblem } from './providers';
import { AgentError, runAgent } from './run';

const text = { type: 'string', minLength: 1 };
const object = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const list = (items: object) => ({ type: 'array', items });

// Length limits are left out on purpose: a long draft is rewritten, not rejected.
const draftSchema = (fields: Record<string, object>) =>
  object({ ...fields, facts: list(object({ claim: text, quote: text })), needs_from_client: list(text) });
const post = { agent: 'post-writer', schema: draftSchema({ text, hashtags: list(text), image_idea: text }) };
const WRITERS = {
  facebook: post,
  instagram: post,
  blog: { agent: 'blog-writer', schema: draftSchema({ title: text, summary: text, body: text, image_idea: text }) },
  email: { agent: 'email-writer', schema: draftSchema({ subject: text, preview_text: text, body: text, button_label: text }) },
};
const CRITIC = 'content-critic';
export const WRITING_AGENTS = [...new Set(Object.values(WRITERS).map((w) => w.agent)), CRITIC];

const criticSchema = object({
  problems: list(object({ problem: text, brief_section: { enum: briefSchema.required } })),
});

const MAX_ASSETS = 20;
const MAX_ASSET_CHARS = 30_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The id of a slot's content item, so that the primary key allows one draft for each slot. */
export function itemId(planId: string, slot: number) {
  const hex = createHash('sha256').update(`${planId.toLowerCase()}:${slot}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** 09:00 on the date in the timezone. */
function nineOClock(date: string, timeZone: string) {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' });
  const offset = (at: number) => Date.parse(`${format.format(at).replace(' ', 'T')}Z`) - at;
  const wall = Date.parse(`${date}T09:00:00Z`);
  // The second step corrects for a clock change between the first guess and the answer.
  return new Date(wall - offset(wall - offset(wall)));
}

interface Asset {
  kind: string;
  title: string;
  body: string;
}

/** Keeps the newest that fit, cutting the last one between words. */
function fitting(assets: Asset[]) {
  let room = MAX_ASSET_CHARS;
  return assets.flatMap(({ kind, title, body }) => {
    const most = room - kind.length - title.length;
    if (most <= 0) return [];
    // Half a number must not become a known number.
    const kept = body.length <= most ? body : body.slice(0, most + 1).replace(/\S*$/, '');
    room = body.length <= most ? most - body.length : 0;
    return [{ kind, title, body: kept }];
  });
}

const strings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : typeof value === 'object' && value !== null ? Object.values(value).flatMap(strings) : [];

interface Deps {
  db: PrismaClient;
  model: Model;
  problem: ReturnType<typeof agentProblem>;
  config?: Config;
  promptDir?: string;
  now?: Date;
}

interface Brief {
  offers: { valid_until?: string | null }[];
  rules: { banned_claims: string[] };
  sources?: unknown;
}

/** Returns only a status code: it becomes the job's output. */
export async function writeSlot(
  { problem, now = new Date(), ...agents }: Deps,
  { clientId, planId, slot }: { clientId: string; planId: string; slot: number },
): Promise<{ status: string }> {
  if (problem) return { status: problem };
  const { db } = agents;
  const plan =
    UUID.test(clientId) && UUID.test(planId)
      ? await db.campaign_plans.findFirst({ where: { id: planId, client_id: clientId } })
      : null;
  if (!plan) return { status: 'bad_request' };
  const { calendar } = plan.data as unknown as { calendar: { date: string; channel: string }[] };
  if (!Number.isInteger(slot) || slot < 0 || slot >= calendar.length) return { status: 'bad_request' };
  const item = calendar[slot]!;
  if (plan.status !== 'approved') return { status: 'plan_not_approved' };

  const campaign = await db.campaigns.findFirstOrThrow({ where: { id: plan.campaign_id, client_id: clientId } });
  if (campaign.status === 'done') return { status: 'campaign_done' };
  if (!Object.hasOwn(WRITERS, item.channel)) return { status: 'not_supported' };
  const channel = item.channel as DraftChannel;
  const client = await db.clients.findUniqueOrThrow({ where: { id: clientId } });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: client.timezone }).format(now);
  if (item.date < today) return { status: 'date_passed' };

  const saved = await db.client_briefs.findFirstOrThrow({ where: { id: campaign.brief_id, client_id: clientId } });
  if (!isComplete(saved.data)) return { status: 'bad_brief' };
  const id = itemId(plan.id, slot);
  if (await db.content_items.findFirst({ where: { id, client_id: clientId } })) return { status: 'already_written' };

  // `sources` only says where answers came from, and its paths hold numbers that are not facts.
  const brief = saved.data as unknown as Brief;
  delete brief.sources;
  brief.offers = brief.offers.filter((offer) => !offer.valid_until || offer.valid_until >= item.date);
  const assets = await db.client_assets.findMany({
    where: { client_id: clientId, body: { not: null } },
    orderBy: { created_at: 'desc' },
    take: MAX_ASSETS,
    select: { kind: true, title: true, body: true },
  });

  // Emails are hidden before cutting, so that no part of an address is left.
  const given = withoutEmails({ brief, plan: plan.data, slot: item }) as { brief: object };
  const input = { ...given, assets: fitting(withoutEmails(assets) as Asset[]) };
  const known = strings([input.brief, input.assets]);
  const problemsIn = (draft: Draft) => draftProblems(channel, draft, known, brief.rules.banned_claims);

  const ask = async (agent: string, schema: object, more: object = {}) => {
    const request = { clientId, campaignId: campaign.id, agent, schema, input: { ...input, ...(withoutEmails(more) as object) } };
    return (await runAgent(agents, request)).output;
  };

  try {
    const writer = WRITERS[channel];
    let draft = (await ask(writer.agent, writer.schema)) as Draft;
    const found = problemsIn(draft);
    const critic = ((await ask(CRITIC, criticSchema, { draft })) as { problems: object[] }).problems;
    if (found.length || critic.length) {
      draft = (await ask(writer.agent, writer.schema, { draft, problems: [...found, ...critic] })) as Draft;
    }

    await db.$transaction([
      db.content_items.create({
        data: {
          id,
          client_id: clientId,
          campaign_id: campaign.id,
          channel,
          planned_for: nineOClock(item.date, client.timezone),
        },
      }),
      db.content_versions.create({
        data: {
          client_id: clientId,
          content_item_id: id,
          version: 1,
          body: draft as unknown as Prisma.InputJsonValue,
          check_results: { problems: problemsIn(draft), critic } as Prisma.InputJsonValue,
        },
      }),
    ]);
  } catch (error) {
    if (error instanceof AgentError) return { status: error.code };
    // Another run saved this slot first.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { status: 'already_written' };
    throw error;
  }
  return { status: 'done' };
}
