import { existsSync } from 'node:fs';
import { PgBoss } from 'pg-boss';
import { HEARTBEAT_QUEUE } from '../heartbeat';

if (existsSync('.env')) process.loadEnvFile('.env');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('The worker needs DATABASE_URL. Run `npm run setup` or set it in the environment.');
  process.exit(1);
}

const boss = new PgBoss(connectionString);
boss.on('error', (error) => console.error('pg-boss:', error.message));

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  // A stop that hangs, for example on a lost database, must not keep the process alive.
  setTimeout(() => process.exit(0), 8_000).unref();
  await boss.stop({ timeout: 5_000 }).catch((error: Error) => console.error('Stopping:', error.message));
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

try {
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
