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
  return { app: 'ok', database: 'ok', worker: await workerStatus(client) };
}

async function workerStatus(client: Awaited<ReturnType<typeof db>>): Promise<Status> {
  try {
    const rows = await client.$queryRaw<unknown[]>`
      select 1 from pgboss.job
      where name = ${HEARTBEAT_QUEUE} and state = 'completed' and completed_on > now() - interval '3 minutes'
      limit 1`;
    return rows.length ? 'ok' : 'down';
  } catch {
    // Includes a database where no worker has ever created the pgboss tables.
    return 'down';
  }
}
