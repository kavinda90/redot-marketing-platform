// The planning job: its queue, and how the web app adds one and reads how the last one went.
import { queue } from './intake-queue';

export const PLANNING_QUEUE = 'planning';
/**
 * `exclusive` allows one waiting or running job per key, the campaign. No automatic retries: each run is paid.
 * The time is longer than the longest run, so that the key is not freed while paid calls still run.
 * Finished jobs are never deleted: a deleted job frees its id, and an old page could then start it again.
 */
export const PLANNING_OPTIONS = { policy: 'exclusive', retryLimit: 0, expireInSeconds: 2_400, deleteAfterSeconds: 0 } as const;

/**
 * The request is the job's id, so one loaded page starts one job at most. Nothing is added either while
 * this campaign has a job waiting or running.
 */
export async function queuePlanning(clientId: string, campaignId: string, request: string) {
  const data = { clientId: clientId.toLowerCase(), campaignId: campaignId.toLowerCase() };
  const boss = await queue();
  await boss.send(PLANNING_QUEUE, data, { ...PLANNING_OPTIONS, id: request, singletonKey: data.campaignId });
}

const GENERAL = 'something went wrong while planning';
const REASONS: Record<string, string> = {
  not_set_up: 'AI is not set up',
  bad_provider: 'the AI provider setting is wrong',
  cap_reached: 'the monthly AI cap is reached',
  kill_switch: 'the kill switch is on',
  too_long: 'the brief is too long',
  deadline_passed: "the goal's deadline in the brief has passed",
  no_channels: 'no channel in the brief can be used',
  bad_brief: 'the brief is not complete',
  brief_not_confirmed: 'the brief is not confirmed',
  checks_failed: 'the plan broke the budget, date or channel rules twice',
  timeout: 'the AI did not answer in time',
};

/** `earlier` is an unfinished job from before the newest decision: it blocks a new one, and says nothing. */
export type PlanningStatus =
  | { state: 'waiting' | 'running' | 'finished' | 'earlier' }
  | { state: 'failed'; reason: string };

/** Undefined when there is nothing to say. Job output is not trusted. */
export function readStatus(
  job: { state: string; output?: unknown; createdOn: Date },
  decidedAt?: Date | null,
): PlanningStatus | undefined {
  const unfinished = ['created', 'retry', 'active'].includes(job.state);
  if (decidedAt && job.createdOn < decidedAt) return unfinished ? { state: 'earlier' } : undefined;
  if (unfinished) return { state: job.state === 'active' ? 'running' : 'waiting' };
  const status = job.state === 'completed' ? (job.output as { status?: unknown } | null)?.status : undefined;
  if (status === 'done') return { state: 'finished' };
  // The page already shows the plan, or the campaign's state.
  if (status === 'not_planning' || status === 'already_planned') return undefined;
  const reason = typeof status === 'string' && Object.hasOwn(REASONS, status) ? REASONS[status]! : GENERAL;
  return { state: 'failed', reason };
}

/** About this campaign's latest job. `decidedAt` is when its newest plan was decided. */
export async function planningStatus(clientId: string, campaignId: string, decidedAt?: Date | null) {
  // The worker installs pg-boss and makes the queue. Until it first has, there are no jobs to report,
  // and both steps below would fail as if the queue did not answer.
  const boss = await queue().catch((error: Error) => {
    if (error.message === 'pg-boss is not installed') return undefined;
    throw error;
  });
  if (!boss || !(await boss.getQueue(PLANNING_QUEUE))) return undefined;
  const [job] = await boss.findJobs<{ clientId?: string }>(PLANNING_QUEUE, {
    key: campaignId.toLowerCase(),
    orderBy: { createdOn: 'desc' },
    limit: 1,
  });
  return job && job.data.clientId === clientId.toLowerCase() ? readStatus(job, decidedAt) : undefined;
}
