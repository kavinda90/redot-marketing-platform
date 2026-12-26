import { existsSync } from 'node:fs';
import { PgBoss } from 'pg-boss';
import { open } from '../db';
import { HEARTBEAT_QUEUE } from '../heartbeat';

if (existsSync('.env')) process.loadEnvFile('.env');

let boss: PgBoss | undefined;

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  // A stop that hangs, for example on a lost database, must not keep the process alive.
  setTimeout(() => process.exit(0), 8_000).unref();
  await boss?.stop({ timeout: 5_000 }).catch((error: Error) => console.error('Stopping:', error.message));
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

try {
  // All three logins are proven before any job can run.
  for (const part of ['queue', 'agent', 'executor'] as const) await (await open(part)).$disconnect();
  // The migration made the schema; the queue login may not create one.
  boss = new PgBoss({ connectionString: process.env.QUEUE_DATABASE_URL, createSchema: false });
  boss.on('error', (error) => console.error('pg-boss:', error.message));
  await boss.start();
  await boss.createQueue(HEARTBEAT_QUEUE);
  await boss.work(HEARTBEAT_QUEUE, async () => {});
  await boss.schedule(HEARTBEAT_QUEUE, '* * * * *');
  await boss.send(HEARTBEAT_QUEUE);
  console.log('Worker started.');
} catch (error) {
  // Stopping closes pg-boss under the calls above, so they fail. stop() does the exit then.
  if (!stopping) {
    console.error('The worker could not start:', (error as Error).message);
    process.exit(1);
  }
}
