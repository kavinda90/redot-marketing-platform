// Reading a client's campaigns and their plans.
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import schema from '../../schemas/campaign-plan.schema.json';
import { db } from '../db';

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A plan that matches schemas/campaign-plan.schema.json. */
export interface CampaignPlan {
  summary: string;
  starts_on: string;
  ends_on: string;
  target: { metric: string; low: number; high: number; reasoning: string; confidence: string };
  themes: { name: string; message: string; audience: string; why: string }[];
  channels: { channel: string; role: string; ads_cents: number; metric: string }[];
  channels_left_out?: { channel: string; why: string }[];
  total_ads_cents: number;
  calendar: {
    date: string;
    channel: string;
    theme: string;
    format: string;
    idea: string;
    call_to_action: string;
    needs_from_client?: string;
  }[];
  evidence: { claim: string; basis: 'client' | 'source' | 'assumption'; url?: string }[];
  risks: string[];
  stop_or_change_if: { check_on: string; condition: string; then: string }[];
}

const ajv = new Ajv2020({ strict: true, strictTypes: false, strictRequired: false });
addFormats.default(ajv);
const validate = ajv.compile(schema);

export const isPlan = (data: unknown): data is CampaignPlan => validate(data) === true;

export type PlanState = 'waiting for a decision' | 'approved' | 'sent back' | 'rejected' | 'replaced';

/**
 * Reject and send back are both `rejected` in the database. It was a rejection if it is the newest
 * version and its campaign has ended.
 */
export function planState(status: string, newest: boolean, campaignStatus: string): PlanState {
  if (status === 'proposed') return 'waiting for a decision';
  if (status !== 'rejected') return status as PlanState;
  return newest && campaignStatus === 'done' ? 'rejected' : 'sent back';
}

export async function listCampaigns(clientId: string) {
  const client = await db('web');
  const found = await client.campaigns.findMany({
    where: { client_id: clientId },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      status: true,
      brief_id: true,
      campaign_plans: { orderBy: { version: 'desc' }, take: 1, select: { version: true, status: true } },
    },
  });
  return found.map(({ id, name, status, brief_id, campaign_plans: [plan] }) => ({
    id,
    name,
    status,
    briefId: brief_id,
    plan: plan && { version: plan.version, state: planState(plan.status, true, status) },
  }));
}

/** The campaign with its client and its plans, newest first. Null when unknown or another client's. */
export async function readCampaign(clientId: string, campaignId: string) {
  if (!UUID.test(clientId) || !UUID.test(campaignId)) return null;
  const db_ = await db('web');
  const campaign = await db_.campaigns.findFirst({
    where: { id: campaignId, client_id: clientId },
    select: { name: true, status: true, clients: { select: { name: true, timezone: true, currency: true } } },
  });
  if (!campaign) return null;
  const rows = await db_.campaign_plans.findMany({
    where: { client_id: clientId, campaign_id: campaignId },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, status: true, data: true, note: true, decided_at: true, users: { select: { name: true } } },
  });
  const plans = rows.map(({ status, users, ...plan }, index) => ({
    ...plan,
    decidedBy: users?.name,
    state: planState(status, index === 0, campaign.status),
  }));
  return { name: campaign.name, status: campaign.status, client: campaign.clients, plans };
}
