// The intake job: its queue, and how the web app adds one and reads how the last one went.
import { PgBoss } from 'pg-boss';
import { db } from './db';

export const INTAKE_QUEUE = 'intake';
/**
 * `exclusive` allows one waiting or running job per key, the client. No automatic retries.
 * The time covers two model attempts and the website.
 */
export const INTAKE_OPTIONS = { policy: 'exclusive', retryLimit: 0, expireInSeconds: 240 } as const;
const TIMEOUT_MS = 1_500;

let started: Promise<PgBoss> | undefined;

async function start() {
  // Proves the login is the queue's.
  await db('queue');
  const options = {
    connectionString: process.env.QUEUE_DATABASE_URL,
    connectionTimeoutMillis: TIMEOUT_MS,
    query_timeout: TIMEOUT_MS,
    // The worker looks after the queue. The web app only adds and reads jobs.
    supervise: false,
    schedule: false,
    migrate: false,
    createSchema: false,
  };
  const boss = new PgBoss(options);
  boss.on('error', () => console.error('intake queue: the database did not answer'));
  await boss.start();
  return boss;
}

/** Shared with the planning queue, so that the app holds one connection to the queue. */
export const queue = () =>
  (started ??= start().catch((error: Error) => {
    started = undefined;
    throw error;
  }));

/** Adds a job, unless this client already has one waiting or running. */
export async function requestIntake(clientId: string) {
  const id = clientId.toLowerCase();
  const boss = await queue();
  await boss.send(INTAKE_QUEUE, { clientId: id }, { ...INTAKE_OPTIONS, singletonKey: id });
}

const REASONS: Record<string, string> = {
  website_unreachable: 'the website could not be reached',
  website_empty: 'the website has no readable text',
  not_set_up: 'AI is not set up',
  bad_provider: 'the AI provider setting is wrong',
  too_long: 'the brief is too long',
  cap_reached: 'the monthly AI cap is reached',
  kill_switch: 'the kill switch is on',
};

/** One line about this client's latest job, or undefined when there is none. Job output is not trusted. */
export async function intakeStatus(clientId: string): Promise<string | undefined> {
  const boss = await queue();
  const [job] = await boss.findJobs(INTAKE_QUEUE, {
    key: clientId.toLowerCase(),
    orderBy: { createdOn: 'desc' },
    limit: 1,
  });
  if (!job) return undefined;
  if (['created', 'retry', 'active'].includes(job.state)) return 'waiting';
  const status = job.state === 'completed' ? (job.output as { status?: unknown } | null)?.status : undefined;
  if (status === 'done') return 'finished';
  const reason = typeof status === 'string' && Object.hasOwn(REASONS, status) ? REASONS[status] : 'the agent failed';
  return `failed: ${reason}`;
}
