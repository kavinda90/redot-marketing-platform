// P-046 criteria 3 to 6: sign-in and the agent runner's cost reservation around a stalled database.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { fakeModel } from '../../src/agents/fake-model';
import { sql } from './P-001-helpers';
import { setupStack, type Stack } from './P-002-helpers';
import { DOMAIN, addPerson, linkOf, sessionCount, type Person } from './P-033-helpers';
import { DIRECTIONS, lane, rejectsStalled, settle, submission, writeStraightAfter } from './P-046-helpers';

let stack: Stack;
let promptDir: string;

beforeAll(async () => {
  stack = await setupStack('stallsign');
  promptDir = mkdtempSync(join(tmpdir(), 'p046-prompts-'));
  writeFileSync(join(promptDir, 'writer.md'), 'Write one headline.\n');
}, 120_000);

afterAll(async () => {
  if (promptDir) rmSync(promptDir, { recursive: true, force: true });
  await stack?.drop();
}, 60_000);

const query = (q: string) => sql(stack.owner, q);

const cases = (points: [string, string][]) =>
  points.flatMap(([at, pattern]) => DIRECTIONS.map((direction) => ({ at, pattern, direction })));

describe('criteria 3, 5 and 6: signIn', () => {
  const claims = (p: Person) => ({ iss: 'https://id.example', ...p.account });

  test.concurrent.for(
    cases([
      ['BEGIN', 'BEGIN'],
      ['reading the person', 'for update'],
      ['counting links', 'COUNT('],
      ['linking the account', 'UPDATE "public"."users"'],
      ['the session insert', 'insert into sessions'],
      ['COMMIT', 'COMMIT'],
    ]),
  )(
    'criteria 3, 5 and 6: signIn with the $direction stalled at $at',
    { timeout: 60_000 },
    async ({ pattern, direction }, { expect }) => {
      const l = await lane(stack, 'web');
      try {
        const first = await addPerson(stack.owner, 'viewer');
        const second = await addPerson(stack.owner, 'viewer');
        const signIn = (p: Person) => l.session.signIn(claims(p), DOMAIN);

        l.proxy.arm(pattern, direction);
        await rejectsStalled(expect, l, () => signIn(first));
        const next = await signIn(second).catch((e: Error) => e.message);
        await settle(l);

        expect.soft(next, 'criterion 3: the next sign-in').toHaveProperty('token');
        if (typeof next === 'object' && 'token' in next) {
          expect.soft(await l.session.checkRole(next.token, 'viewer'), 'criterion 3: its token').toMatchObject({ id: second.id });
        }
        const linked = (await linkOf(stack.owner, first.id)) !== '- -';
        expect.soft(await sessionCount(stack.owner, first.id), 'criterion 6: link and session together').toBe(linked ? 1 : 0);
        expect.soft(await l.stuck(), 'criterion 5: sessions idle in transaction').toBe('0');
        const spare = await addPerson(stack.owner, 'viewer');
        await l.client.users.updateMany({ where: { id: spare.id }, data: { role: 'approver' } });
        expect.soft(await query(`select role from users where id = '${spare.id}'`), 'criterion 5: a plain write').toBe('approver');

        const again = await signIn(first);
        expect.soft(again, 'criterion 6: signing in again').toHaveProperty('token');
        if ('token' in again) {
          expect.soft(await l.session.checkRole(again.token, 'viewer')).toMatchObject({ id: first.id });
        }
      } finally {
        await l.close();
      }
    },
  );
});

describe('criteria 4, 5 and 6: the reservation in runAgent', () => {
  const config = {
    models: { m1: { inputCentsPerMillion: 300, outputCentsPerMillion: 1500 } },
    agents: { writer: { model: 'm1', maxOutputTokens: 1000, timeoutMs: 5000 } },
  };
  const schema = { type: 'object', required: ['headline'], properties: { headline: { type: 'string' } } };
  const good = () => fakeModel([{ text: '{"headline":"Hi"}', inputTokens: 1000, outputTokens: 500 }]);
  const addClient = async () => {
    const { id, name } = submission();
    const by = (await addPerson(stack.owner, 'owner')).id;
    await query(`insert into clients (id, name, timezone, currency, created_by)
      values ('${id}', '${name}', 'America/Vancouver', 'CAD', '${by}')`);
    return id;
  };
  const runs = (id: string) =>
    query(`select count(*) || ' ' || coalesce(string_agg(status, ','), '') from agent_runs where client_id = '${id}'`);

  test.concurrent.for(
    cases([
      ['BEGIN', 'BEGIN'],
      ['the isolation level', 'SET TRANSACTION ISOLATION LEVEL'],
      ['the advisory lock', 'pg_advisory_xact_lock(hashtextextended'],
      ['reading the cap', 'monthly_llm_cap_cents'],
      ['the run insert', 'INSERT INTO "public"."agent_runs"'],
      ['COMMIT', 'COMMIT'],
    ]),
  )(
    'criteria 4, 5 and 6: runAgent with the $direction stalled at $at',
    { timeout: 60_000 },
    async ({ pattern, direction }, { expect }) => {
      const l = await lane(stack, 'agent');
      try {
        const first = await addClient();
        const second = await addClient();
        const run = (clientId: string, model = good()) =>
          l.run.runAgent({ db: l.client, model, config, promptDir }, { clientId, agent: 'writer', input: {}, schema });

        const model = good();
        l.proxy.arm(pattern, direction);
        await rejectsStalled(expect, l, () => run(first, model));
        expect.soft(model.calls, 'criterion 4: no model call').toHaveLength(0);
        const next = await run(second).then(
          () => 'done',
          (e: Error) => e.message,
        );
        await settle(l);

        expect.soft(next, 'criterion 4: the next run').toBe('done');
        expect.soft(await runs(second), 'criterion 4: its row is stored').toBe('1 done');
        expect.soft(['0', '1 running'], 'criterion 6: the stalled reservation').toContain(await runs(first));
        expect.soft(await l.stuck(), 'criterion 5: sessions idle in transaction').toBe('0');
        const plain = await l.client.agent_runs.create({
          data: { client_id: second, agent: 'plain', model: 'm1', prompt_ref: 'none', input: {}, cost_cents: '1' },
          select: { id: true },
        });
        expect.soft(await query(`select count(*) from agent_runs where id = '${plain.id}'`), 'criterion 5: a plain write').toBe('1');

        // Criterion 4: with the cap set to what is stored, the stored rows leave no room for another run.
        await query(`update clients c set monthly_llm_cap_cents =
          (select ceil(sum(cost_cents)) from agent_runs r where r.client_id = c.id) where id = '${second}'`);
        await expect.soft(run(second), 'criterion 4: counted towards the cap').rejects.toMatchObject({ code: 'cap_reached' });
      } finally {
        await l.close();
      }
    },
  );

  test.concurrent.for(DIRECTIONS)(
    'criteria 4 and 5: a write after runAgent with the %s stalled at the run insert is stored',
    { timeout: 60_000 },
    async (direction, { expect }) => {
      const l = await lane(stack, 'agent');
      try {
        const [first, second] = [await addClient(), await addClient()];
        const id = randomUUID();
        l.proxy.arm('INSERT INTO "public"."agent_runs"', direction);
        await rejectsStalled(expect, l, () =>
          l.run.runAgent({ db: l.client, model: good(), config, promptDir }, { clientId: first, agent: 'writer', input: {}, schema }),
        );
        await writeStraightAfter(
          expect,
          l,
          () => l.client.agent_runs.create({ data: { id, client_id: second, agent: 'plain', model: 'm1', prompt_ref: 'none', input: {} } }),
          async () => (await query(`select count(*) from agent_runs where id = '${id}'`)) === '1',
        );
      } finally {
        await l.close();
      }
    },
  );
});
