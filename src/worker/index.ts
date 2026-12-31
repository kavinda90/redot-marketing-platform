import { existsSync } from 'node:fs';
import { PgBoss } from 'pg-boss';
import { runIntake } from '../agents/intake';
import { PLANNING_AGENTS, runPlanning } from '../agents/planning';
import { agentProblem, configuredModel } from '../agents/providers';
import { readWebsite } from '../clients/website';
import { db, open } from '../db';
import { HEARTBEAT_QUEUE } from '../heartbeat';
import { INTAKE_OPTIONS, INTAKE_QUEUE } from '../intake-queue';
import { PLANNING_OPTIONS, PLANNING_QUEUE } from '../planning-queue';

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
  await boss.createQueue(INTAKE_QUEUE, INTAKE_OPTIONS);
  const model = configuredModel();
  await boss.work<{ clientId: string }>(INTAKE_QUEUE, async ([job]) => {
    try {
      const deps = { db: await db('agent'), model, problem: agentProblem('intake'), readWebsite };
      return await runIntake(deps, job!.data.clientId);
    } catch {
      // pg-boss saves a thrown error with the job, and a database error can quote client data.
      console.error('intake: the job failed');
      throw new Error('intake failed');
    }
  });
  await boss.createQueue(PLANNING_QUEUE, PLANNING_OPTIONS);
  await boss.work<{ clientId: string; campaignId: string }>(PLANNING_QUEUE, async ([job]) => {
    try {
      const problem = PLANNING_AGENTS.map((agent) => agentProblem(agent)).find(Boolean);
      return await runPlanning({ db: await db('agent'), model, problem }, job!.data);
    } catch {
      // As for intake: a thrown database error can quote client data.
      console.error('planning: the job failed');
      throw new Error('planning failed');
    }
  });
  console.log('Worker started.');
} catch (error) {
  // Stopping closes pg-boss under the calls above, so they fail. stop() does the exit then.
  if (!stopping) {
    console.error('The worker could not start:', (error as Error).message);
    process.exit(1);
  }
}
