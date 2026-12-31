// Asking for a campaign to be planned, from a plain form post. The job is queued by the route, after the commit.
import type { NextRequest } from 'next/server';
import { settings } from '../auth/provider';
import { SESSION_COOKIE, type checkRole, type Person } from '../auth/session';
import { db } from '../db';
import type { Prisma } from '../generated/prisma/client';
import { refusal } from '../app/refusal';
import { isComplete } from './brief';
import { UUID } from './plans';

const MAX_BYTES = 1_024;
const UNREAD = 'This request could not be read. Nothing was started. Go back and press the button again.';
export const UNSTARTED =
  'The database did not answer, so planning may not have started. Go back and press the button again. It will not start twice.';

export type Back = { href: string; label: string };

/** The fields must be exactly these, once each: `request` is a UUID and `version` a whole number. */
export function readFields<K extends 'request' | 'version'>(body: string, names: K[]): Record<K, string> | null {
  const form = new URLSearchParams(body);
  if ([...form.keys()].sort().join() !== [...names].sort().join()) return null;
  const fields = Object.fromEntries(form) as Record<K, string>;
  const valid = (name: K) => (name === 'request' ? UUID.test(fields[name]) : /^\d{1,9}$/.test(fields[name]));
  return names.every(valid) ? fields : null;
}

/** A permitted form post from our own pages, or the page that refuses it. */
export async function readPress<K extends 'request' | 'version'>(
  request: NextRequest,
  names: K[],
  back: Back,
  check: (token: string) => ReturnType<typeof checkRole>,
) {
  const config = settings();
  // Another site can post a form here, but cannot send our Origin.
  if (!config || request.headers.get('origin') !== config.appUrl.origin) {
    return { refused: refusal(403, 'This request was refused.', back) };
  }
  let person: Person | 'signed_out' | 'forbidden';
  try {
    person = await check(request.cookies.get(SESSION_COOKIE)?.value ?? '');
  } catch {
    return { refused: refusal(503, UNSTARTED, back) };
  }
  if (person === 'forbidden') return { refused: refusal(403, 'Your role does not allow that.', back) };
  if (person === 'signed_out') {
    return { refused: refusal(401, 'You are signed out.', { href: '/sign-in', label: 'Go to sign in' }) };
  }
  const length = request.headers.get('content-length');
  const fields = length !== null && Number(length) <= MAX_BYTES ? readFields(await request.text(), names) : null;
  if (!fields) return { refused: refusal(400, UNREAD, back) };
  return { config, person, fields };
}

class Forbidden extends Error {}

/** Writes the audit row. The database checks the person again; a refusal rolls the whole request back. */
async function audit(tx: Prisma.TransactionClient, clientId: string, campaignId: string, personId: string, request: string) {
  const [row] = await tx.$queryRaw<{ allowed: boolean }[]>`select planning_requested(
    ${clientId}::uuid, ${campaignId}::uuid, ${personId}::uuid, ${request}::uuid) as allowed`;
  if (!row?.allowed) throw new Forbidden();
}

async function inTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | { result: 'forbidden' }> {
  const client = await db('web');
  try {
    return await client.$transaction(async (tx) => {
      // Shorter than the client's own query limit, so the server gives up first and the rollback is clean.
      await tx.$executeRaw`set local statement_timeout = '1200ms'`;
      return work(tx);
    });
  } catch (error) {
    if (error instanceof Forbidden) return { result: 'forbidden' };
    throw error;
  }
}

/**
 * Makes a campaign from the newest brief, with the request as its id. `queue` says a job is wanted: also
 * for a repeat of the request whose campaign has no plan yet, which repairs a job that was never sent.
 */
export function startCampaign(clientId: string, personId: string, request: string) {
  return inTransaction(async (tx) => {
    // The lock makes starts take turns, and keeps the brief from changing underneath.
    await tx.$queryRaw`select 1 from clients where id = ${clientId}::uuid for no key update`;
    const wanted = async (campaignId: string) => {
      await audit(tx, clientId, campaignId, personId, request);
      return { result: 'campaign' as const, campaignId, queue: true };
    };
    const made = await tx.campaigns.findFirst({
      where: { id: request, client_id: clientId },
      select: { status: true, _count: { select: { campaign_plans: true } } },
    });
    if (made) {
      if (made.status === 'planning' && made._count.campaign_plans === 0) return wanted(request);
      return { result: 'campaign' as const, campaignId: request, queue: false };
    }
    const brief = await tx.client_briefs.findFirst({ where: { client_id: clientId }, orderBy: { version: 'desc' } });
    if (!brief?.confirmed_at || !isComplete(brief.data)) return { result: 'client' as const };
    const open = await tx.campaigns.findFirst({
      where: { client_id: clientId, brief_id: brief.id, status: { not: 'done' } },
      select: { id: true },
    });
    if (open) return { result: 'campaign' as const, campaignId: open.id, queue: false };
    const count = await tx.campaigns.count({ where: { client_id: clientId } });
    await tx.campaigns.create({ data: { id: request, client_id: clientId, brief_id: brief.id, name: `Campaign ${count + 1}` } });
    return wanted(request);
  });
}

/** For a campaign with no plan (version 0), or whose newest plan, this version, was sent back. */
export async function requestPlanning(clientId: string, campaignId: string, personId: string, version: number, request: string) {
  if (!UUID.test(campaignId)) return { result: 'missing' as const };
  return inTransaction(async (tx) => {
    await tx.$queryRaw`select 1 from campaigns where id = ${campaignId}::uuid and client_id = ${clientId}::uuid for no key update`;
    const campaign = await tx.campaigns.findFirst({ where: { id: campaignId, client_id: clientId }, select: { status: true } });
    if (!campaign) return { result: 'missing' as const };
    const newest = await tx.campaign_plans.findFirst({
      where: { campaign_id: campaignId, client_id: clientId },
      orderBy: { version: 'desc' },
      select: { version: true, status: true },
    });
    const due = campaign.status === 'planning' && (!newest || newest.status === 'rejected');
    if (!due || (newest?.version ?? 0) !== version) return { result: 'stale' as const };
    await audit(tx, clientId, campaignId, personId, request);
    return { result: 'queue' as const };
  });
}
