// P-053, found after the build. No worker runs after the queue is made: job states are written as the worker
// would leave them.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { closeEnvironment, environment, planPath, type Env } from './P-007-helpers';
import { staffApp, stopApp } from './P-033-helpers';
import { KEY, NEXT, WAITING, failed, jobs, planAgain, sentBack, setJob, view, withWorker } from './P-053-helpers';

let env: Env;

beforeAll(async () => {
  env = await environment('p053break');
  await withWorker(env, {}, async () => {});
}, 500_000);
afterAll(async () => {
  await closeEnvironment(env);
}, 60_000);

/** The app again, with its database sessions in another time zone, as a server's own setting would put them. */
async function inZone(zone: string, work: (there: Env) => Promise<void>) {
  const database = new URL(env.w.stack.urls.web).pathname.slice(1);
  await sql(env.w.stack.owner, `alter database "${database}" set timezone = '${zone}'`);
  const app = await staffApp(env.w.stack, env.w.provider.issuer, { [KEY]: '' });
  try {
    // Pages are read from `origin`, posts go to `app`: both must be the new one.
    await work({ ...env, w: { ...env.w, app, origin: new URL(app.url).origin } });
  } finally {
    await stopApp(app);
    await sql(env.w.stack.owner, `alter database "${database}" reset timezone`);
  }
}

describe('criteria 7 and 8: a database that does not keep time in UTC', () => {
  test('criterion 7: east of UTC, a job asked for after a send back is still shown', async () => {
    await inZone('Asia/Colombo', async (there) => {
      const p = await sentBack(there);
      expect((await planAgain(there, p, 1)).status).toBe(303);
      expect((await view(there, planPath(p))).text).toContain(WAITING);
      await setJob(there, p.campaignId, 'completed', { status: 'cap_reached' });
      expect((await view(there, planPath(p))).text).toContain(failed('the monthly AI cap is reached'));
    });
  }, 90_000);

  test('criterion 8: west of UTC, a job from before the decision is still not shown', async () => {
    await inZone('America/New_York', async (there) => {
      const p = await sentBack(there);
      expect((await planAgain(there, p, 1)).status).toBe(303);
      await setJob(there, p.campaignId, 'completed', { status: 'timeout' });
      // The job is made an hour older than the decision.
      await sql(there.w.stack.owner, `update pgboss.job set created_on = now() - interval '1 hour' where data->>'campaignId' = '${p.campaignId}'`);
      const seen = await view(there, planPath(p));
      expect(seen.text).not.toContain('Planning failed');
      expect(seen.text).toContain(NEXT);
    });
  }, 90_000);
});

test('criterion 4: a button left loaded for over a week starts no second job', async () => {
  const p = await sentBack(env);
  const id = randomUUID();
  expect((await planAgain(env, p, 1, id)).status).toBe(303);
  await setJob(env, p.campaignId, 'completed', { status: 'timeout' });
  // Eight days pass, and pg-boss cleans up: its own rule for which finished jobs to delete.
  await sql(
    env.w.stack.owner,
    `update pgboss.job set created_on = created_on - interval '8 days', completed_on = completed_on - interval '8 days'
       where data->>'campaignId' = '${p.campaignId}';
     delete from pgboss.job where data->>'campaignId' = '${p.campaignId}' and deletion_seconds > 0
       and completed_on + deletion_seconds * interval '1s' < now()`,
  );
  expect((await planAgain(env, p, 1, id)).status).toBe(303);
  expect((await jobs(env, p.clientId)).filter((job) => job.state === 'created')).toEqual([]);
}, 60_000);
