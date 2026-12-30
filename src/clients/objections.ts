// What the critic objected to in one plan version. No plan id is saved with a run, so runs are matched
// to the version by what they read and wrote. See agents/planning.ts.
import briefSchema from '../../schemas/client-brief.schema.json';
import { db } from '../db';
import { hideEmails } from './website';

export interface Objection {
  problem: string;
  brief_section: string;
}
/** `read` says what the critic read: the version itself, or the draft before it. */
export interface Reading {
  read: 'version' | 'draft';
  objections: Objection[];
}

function objectionsIn(output: unknown): Objection[] | null {
  const problems = (output as { problems?: unknown } | null)?.problems;
  if (!Array.isArray(problems)) return null;
  const valid = problems.every(
    (p: Partial<Objection> | null) =>
      typeof p?.problem === 'string' && p.problem !== '' && briefSchema.required.includes(p.brief_section as string),
  );
  return valid ? (problems as Objection[]).map(({ problem, brief_section }) => ({ problem, brief_section })) : null;
}

/** One reading per matching pair of runs. Null unless all of them can be read and say the same. */
export function agreed(rows: { rewrite: boolean | null; output: unknown }[]): Reading | null {
  const readings = rows.map(({ rewrite, output }): Reading | null => {
    const objections = objectionsIn(output);
    // planning.ts rewrites whenever there are objections, so objections without a rewrite are not this plan's.
    if (!objections || (!rewrite && objections.length)) return null;
    return { read: rewrite ? 'draft' : 'version', objections };
  });
  const first = readings[0];
  const same = JSON.stringify(first);
  return first && readings.every((reading) => JSON.stringify(reading) === same) ? first : null;
}

/** Null when the objections cannot be read. It never throws, so that the page and the decision still work. */
export async function readObjections(clientId: string, planId: string): Promise<Reading | null> {
  try {
    const client = await db('web');
    const plan = await client.campaign_plans.findFirst({ where: { id: planId, client_id: clientId }, select: { data: true } });
    if (!plan) return null;
    // The critic was sent the plan without email addresses.
    const hidden = JSON.stringify(plan.data, (_key, v: unknown) => (typeof v === 'string' ? hideEmails(v) : v));
    const rows = await client.$transaction(async (tx) => {
      await tx.$executeRaw`set local statement_timeout = '1200ms'`;
      // Times and JSON are compared in the database: JavaScript dates drop microseconds.
      return tx.$queryRaw<{ rewrite: boolean | null; output: unknown }[]>`
        with p as (
          select campaign_id, version, data, created_at from campaign_plans
          where id = ${planId}::uuid and client_id = ${clientId}::uuid
        ), r as (
          select a.agent, a.input, a.output from agent_runs a join p on a.campaign_id = p.campaign_id
          where a.client_id = ${clientId}::uuid and a.status = 'done' and a.created_at <= p.created_at
            and a.created_at > coalesce((
              select max(e.created_at) from campaign_plans e
              where e.campaign_id = p.campaign_id and e.version < p.version), '-infinity')
        )
        select l.input ? 'problems' as rewrite, c.output
        from r l
        left join r c on c.agent = 'critic'
          and c.input->'plan' = case when l.input ? 'problems' then l.input->'plan' else ${hidden}::jsonb end
        where l.agent = 'lead-strategist' and l.output = (select data from p)
          -- A rewrite that changed nothing: the draft run has the same output, but the rewrite says what was read.
          and (l.input ? 'problems' or not exists (
            select 1 from r x where x.agent = 'lead-strategist' and x.output = l.output
              and x.input ? 'problems' and x.input->'plan' = ${hidden}::jsonb))`;
    });
    return agreed(rows);
  } catch {
    console.error('plan objections: the database did not give them');
    return null;
  }
}
