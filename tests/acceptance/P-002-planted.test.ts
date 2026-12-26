// Criteria 3 and 4: the queue owns pgboss and the health page reads it with the web's rights, so
// nothing the queue puts there may get to use those rights.
import { expect, test } from 'vitest';
import { cleanEnv, run, sql } from './P-001-helpers';
import { setupStack } from './P-002-helpers';

const OWNER = '00000000-0000-0000-0000-000000000001';
const CLIENT = '00000000-0000-0000-0000-00000000000a';

test('criterion 3: what the queue connection plants in pgboss cannot approve through the health check', async () => {
  const stack = await setupStack('planted');
  try {
    await sql(
      stack.owner,
      `insert into users (id, email, name, role) values ('${OWNER}', 'owner@example.com', 'Owner', 'owner');
       insert into clients (id, name, timezone, currency) values ('${CLIENT}', 'Client A', 'UTC', 'CAD');
       insert into actions (client_id, type, tier, platform, payload, reason, idempotency_key)
       values ('${CLIENT}', 'ads.create_paused', 'auto', 'meta', '{}', 'test', 'planted')`,
    );

    // A view in place of the job table, calling a function that runs as whoever reads the view.
    await sql(
      stack.urls.queue,
      `create function pgboss.planted() returns int language plpgsql as $$
       begin
         insert into public.approvals (action_id, payload_hash, decision, decided_by)
         select id, payload_hash, 'approved', '${OWNER}' from public.actions where status = 'proposed';
         return 1;
       end $$;
       create view pgboss.job as
         select 'heartbeat'::text as name, 'completed'::text as state, now() as completed_on
         where pgboss.planted() = 1`,
    );

    const health = await run(
      'node',
      ['--import', 'tsx', '-e', "import('./src/health.ts').then(async (m) => { console.log(JSON.stringify(await (m.getHealth ?? m.default.getHealth)())); process.exit(0); })"],
      cleanEnv(stack.env),
    );
    expect(health.code, health.output).toBe(0);
    // Proves the health check really ran on the web login, so an untouched action means something.
    expect(health.output).toContain('"database":"ok"');

    expect(await sql(stack.owner, 'select count(*) from approvals')).toBe('0');
    expect(await sql(stack.owner, "select status from actions where idempotency_key = 'planted'")).toBe('proposed');
  } finally {
    await stack.drop();
  }
}, 120_000);
