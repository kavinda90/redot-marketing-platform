import { db } from './db';
import { HEARTBEAT_QUEUE } from './heartbeat';

export type Status = 'ok' | 'down' | 'unknown';

export async function getHealth(): Promise<{ app: Status; database: Status; worker: Status }> {
  try {
    await db().$queryRaw`select 1`;
  } catch {
    return { app: 'ok', database: 'down', worker: 'unknown' };
  }
  return { app: 'ok', database: 'ok', worker: await workerStatus() };
}

async function workerStatus(): Promise<Status> {
  try {
    const rows = await db().$queryRaw<unknown[]>`
      select 1 from pgboss.job
      where name = ${HEARTBEAT_QUEUE} and state = 'completed' and completed_on > now() - interval '3 minutes'
      limit 1`;
    return rows.length ? 'ok' : 'down';
  } catch {
    // Includes a database where no worker has ever created the pgboss schema.
    return 'down';
  }
}
