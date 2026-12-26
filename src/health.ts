import { db } from './db';
import { HEARTBEAT_QUEUE } from './heartbeat';

export type Status = 'ok' | 'down' | 'unknown';

export async function getHealth(): Promise<{ app: Status; database: Status; worker: Status }> {
  let client;
  try {
    client = await db('web');
    await client.$queryRaw`select 1`;
  } catch {
    return { app: 'ok', database: 'down', worker: 'unknown' };
  }
  return { app: 'ok', database: 'ok', worker: await workerStatus() };
}

// On the queue login only: the queue owns pgboss, so whatever it put there runs with the reader's rights.
async function workerStatus(): Promise<Status> {
  try {
    const client = await db('queue');
    const rows = await client.$queryRaw<unknown[]>`
      select 1 from pgboss.job
      where name = ${HEARTBEAT_QUEUE} and state = 'completed' and completed_on > now() - interval '3 minutes'
      limit 1`;
    return rows.length ? 'ok' : 'down';
  } catch {
    // Includes a missing or wrong queue login, and a database where no worker has created the pgboss tables.
    return 'down';
  }
}
