// A person's decision on a campaign plan. It is an approval, so it lives with the policy code.
import { textProblem } from '../clients/brief';
import { isPlan, planState, UUID, type PlanState } from '../clients/plans';
import { db } from '../db';

const DECISIONS = ['approve', 'reject', 'send_back'] as const;
export type Decision = (typeof DECISIONS)[number];
const NOTE_LIMIT = 5_000;

type Refused = { message: string; fields?: Record<string, string> };

const noteRefused = (message: string): Refused => ({ message, fields: { note: message } });

/** The decision and its note, or why the request is refused. A blank note is no note. */
export function readDecision(body: unknown): { decision: Decision; note: string | null } | Refused {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { message: 'This request cannot be read.' };
  if (Object.keys(body).some((key) => key !== 'decision' && key !== 'note')) {
    return { message: 'This request holds a field that is not accepted.' };
  }
  const { decision, note: sent } = body as { decision?: unknown; note?: unknown };
  if (!DECISIONS.includes(decision as Decision)) return { message: 'Choose to approve, reject or send back.' };
  if (sent !== undefined && sent !== null && typeof sent !== 'string') return noteRefused('The note must be text.');
  const note = sent?.trim() || null;
  if (note && textProblem(note, Infinity)) {
    return noteRefused('The note holds a character that cannot be saved. Type it again without it.');
  }
  if (note && textProblem(note, NOTE_LIMIT)) return noteRefused('Use 5,000 characters or fewer.');
  if (decision === 'approve' && note) {
    return noteRefused('An approval cannot carry a note. Clear the note, or send the plan back.');
  }
  if (decision === 'send_back' && !note) return noteRefused('Write a note that says what to change.');
  return { decision: decision as Decision, note };
}

const OUTCOMES = {
  approve: { status: 'approved', campaign: 'active', state: 'approved' },
  reject: { status: 'rejected', campaign: 'done', state: 'rejected' },
  send_back: { status: 'rejected', campaign: 'planning', state: 'sent back' },
} as const;

export type Decided =
  | { result: 'saved' | 'repeat'; state: PlanState }
  | { result: 'missing' }
  | { result: 'stale' }
  | { result: 'damaged' };

/**
 * Changes the plan and its campaign together. The database checks the person, sets the time and writes
 * the audit row. The lock on the campaign makes decisions on it take turns.
 */
export async function decidePlan(
  clientId: string,
  planId: string,
  personId: string,
  decision: Decision,
  note: string | null,
): Promise<Decided> {
  if (!UUID.test(clientId) || !UUID.test(planId)) return { result: 'missing' };
  const client = await db('web');
  return client.$transaction(async (tx): Promise<Decided> => {
    // Shorter than the client's own query limit, so the server gives up first and the rollback is clean.
    await tx.$executeRaw`set local statement_timeout = '1200ms'`;
    const where = { id: planId, client_id: clientId };
    const found = await tx.campaign_plans.findFirst({ where, select: { campaign_id: true } });
    if (!found) return { result: 'missing' };
    const campaignId = found.campaign_id;
    await tx.$queryRaw`select 1 from campaigns where id = ${campaignId}::uuid and client_id = ${clientId}::uuid for no key update`;
    // Read again: another decision may have finished while this one waited for the lock.
    const plan = await tx.campaign_plans.findFirstOrThrow({ where });
    const campaign = await tx.campaigns.findFirstOrThrow({ where: { id: campaignId, client_id: clientId } });
    const newest = await tx.campaign_plans.findFirstOrThrow({
      where: { campaign_id: campaignId, client_id: clientId },
      orderBy: { version: 'desc' },
      select: { id: true },
    });

    const outcome = OUTCOMES[decision];
    if (plan.status !== 'proposed') {
      const state = planState(plan.status, newest.id === plan.id, campaign.status);
      const repeat = state === outcome.state && plan.decided_by === personId && plan.note === note;
      return repeat ? { result: 'repeat', state } : { result: 'stale' };
    }
    if (newest.id !== plan.id || campaign.status !== 'planning') return { result: 'stale' };
    if (decision === 'approve' && !isPlan(plan.data)) return { result: 'damaged' };

    const changed = await tx.campaign_plans.updateMany({
      where: { ...where, status: 'proposed' },
      data: { status: outcome.status, decided_by: personId, note },
    });
    if (!changed.count) return { result: 'stale' };
    if (outcome.campaign !== 'planning') {
      await tx.campaigns.updateMany({ where: { id: campaignId, client_id: clientId }, data: { status: outcome.campaign } });
    }
    return { result: 'saved', state: outcome.state };
  });
}
