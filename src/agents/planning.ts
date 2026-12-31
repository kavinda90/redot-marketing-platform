// From a confirmed brief to one saved campaign plan: the channel strategists, the lead, the checks and the critic.
import briefSchema from '../../schemas/client-brief.schema.json';
import planSchema from '../../schemas/campaign-plan.schema.json';
import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { isComplete } from '../clients/brief';
import { hideEmails } from '../clients/website';
import type { Config } from './config';
import type { Model } from './model';
import { MAX_DAYS, planProblems, type Limits, type Plan } from './plan-checks';
import type { agentProblem } from './providers';
import { AgentError, runAgent } from './run';

/** In the order their failures are reported. */
const STRATEGISTS = [
  { key: 'content', agent: 'content-strategist', channels: ['facebook', 'instagram', 'blog'] },
  { key: 'email', agent: 'email-strategist', channels: ['email'] },
  { key: 'ads', agent: 'ads-strategist', channels: ['meta_ads'] },
];
export const PLANNING_AGENTS = [...STRATEGISTS.map((s) => s.agent), 'lead-strategist', 'critic'];

const text = { type: 'string', minLength: 1 };
const object = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const list = (items: object) => ({ type: 'array', items });

const proposalSchema = (channels: string[]) =>
  object({
    use: { type: 'boolean' },
    why: text,
    ideas: list(
      object({
        channel: { enum: channels },
        theme: text,
        format: text,
        idea: text,
        audience: text,
        times_per_week: { type: 'number', minimum: 0 },
      }),
    ),
    ads_cents: { type: 'integer', minimum: 0 },
    metric: text,
    claims: list(object({ claim: text, basis: { enum: ['client', 'assumption'] } })),
    risks: list(text),
  });

const criticSchema = object({
  problems: list(object({ problem: text, brief_section: { enum: briefSchema.required } })),
});

interface Brief {
  goal: { deadline: string; current_value?: number | null };
  budget: { monthly_ads_cents: number };
  channels: { available: string[]; past_results?: string };
  measurement: { conversion_tracking_checked: boolean };
  capacity: { approvals_per_week: number };
}

function limitsFor(
  brief: Brief,
  client: { max_emails_per_week: number },
  spend: { daily_cents: number; monthly_cents: number } | null,
  today: string,
): Limits {
  const { available, past_results } = brief.channels;
  const whyNoAds = [
    !available.includes('meta_ads') && 'the brief does not list it as available',
    !brief.measurement.conversion_tracking_checked && 'conversion tracking is not checked',
    !(brief.budget.monthly_ads_cents > 0) && 'the monthly ads budget is 0',
    !(spend && spend.daily_cents > 0 && spend.monthly_cents > 0) && 'no daily and monthly spending limit above 0 is set for Meta',
  ].filter((why) => why !== false);
  const ads = whyNoAds.length === 0;
  return {
    available_channels: available,
    allowed_channels: available.filter((channel) => channel !== 'meta_ads' || ads),
    channels_left_out: ads ? [] : [{ channel: 'meta_ads', why: `Not allowed: ${whyNoAds.join('; ')}.` }],
    earliest_start: today,
    latest_end: brief.goal.deadline,
    max_days: MAX_DAYS,
    ads: ads
      ? { monthly_cents: Math.min(brief.budget.monthly_ads_cents, spend!.monthly_cents), daily_cents: spend!.daily_cents }
      : { monthly_cents: 0, daily_cents: 0 },
    approvals_per_week: brief.capacity.approvals_per_week,
    emails_per_week: client.max_emails_per_week,
    has_history: Boolean(past_results?.trim()) || (brief.goal.current_value ?? null) !== null,
  };
}

export const withoutEmails = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === 'string' ? hideEmails(v) : v)));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Deps {
  db: PrismaClient;
  model: Model;
  problem: ReturnType<typeof agentProblem>;
  config?: Config;
  promptDir?: string;
  now?: Date;
}

/** Returns only a status code: it becomes the job's output. */
export async function runPlanning(
  { problem, now = new Date(), ...agents }: Deps,
  { clientId, campaignId }: { clientId: string; campaignId: string },
): Promise<{ status: string }> {
  if (problem) return { status: problem };
  const { db } = agents;
  const campaign =
    UUID.test(clientId) && UUID.test(campaignId)
      ? await db.campaigns.findFirst({ where: { id: campaignId, client_id: clientId } })
      : null;
  if (!campaign) return { status: 'bad_request' };
  if (campaign.status !== 'planning') return { status: 'not_planning' };

  const latest = await db.campaign_plans.findFirst({
    where: { client_id: clientId, campaign_id: campaignId },
    orderBy: { version: 'desc' },
  });
  if (latest?.status === 'proposed' || latest?.status === 'approved') return { status: 'already_planned' };

  const saved = await db.client_briefs.findFirstOrThrow({ where: { id: campaign.brief_id, client_id: clientId } });
  if (!saved.confirmed_at) return { status: 'brief_not_confirmed' };
  if (!isComplete(saved.data)) return { status: 'bad_brief' };
  const brief = saved.data as unknown as Brief;

  const client = await db.clients.findUniqueOrThrow({ where: { id: clientId } });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: client.timezone }).format(now);
  if (brief.goal.deadline < today) return { status: 'deadline_passed' };
  const spend = await db.spend_limits.findFirst({ where: { client_id: clientId, platform: 'meta' } });
  const limits = limitsFor(brief, client, spend, today);
  if (limits.allowed_channels.length === 0) return { status: 'no_channels' };

  const ask = async (agent: string, schema: object, more: object = {}) => {
    const input = withoutEmails({ brief, limits, ...more });
    return (await runAgent(agents, { clientId, campaignId, agent, input, schema })).output;
  };

  try {
    const needed = STRATEGISTS.flatMap((s) => {
      const channels = s.channels.filter((channel) => limits.allowed_channels.includes(channel));
      return channels.length ? [{ ...s, channels }] : [];
    });
    // Waits for all of them, so that no paid call is still running when the job ends.
    const results = await Promise.allSettled(needed.map((s) => ask(s.agent, proposalSchema(s.channels))));
    const proposals = Object.fromEntries(
      results.map((result, index) => {
        if (result.status === 'rejected') throw result.reason;
        return [needed[index]!.key, result.value];
      }),
    );

    const leadInput = {
      proposals,
      ...(latest?.status === 'rejected' ? { rejected_plan: { plan: latest.data, note: latest.note } } : {}),
    };
    let plan = (await ask('lead-strategist', planSchema, leadInput)) as Plan;
    const found = planProblems(plan, limits);
    const critic = (await ask('critic', criticSchema, { plan })) as { problems: object[] };
    if (found.length || critic.problems.length) {
      const problems = [...found, ...critic.problems];
      plan = (await ask('lead-strategist', planSchema, { ...leadInput, plan, problems })) as Plan;
      if (planProblems(plan, limits).length) return { status: 'checks_failed' };
    }

    await db.campaign_plans.create({
      data: {
        client_id: clientId,
        campaign_id: campaignId,
        version: (latest?.version ?? 0) + 1,
        data: plan as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    if (error instanceof AgentError) return { status: error.code };
    // Another run saved this version first.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { status: 'already_planned' };
    throw error;
  }
  return { status: 'done' };
}
