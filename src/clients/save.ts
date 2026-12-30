// Saving a submitted client and edits to its brief, and reading clients back.
import { suggestionsFor } from '../agents/intake';
import { db } from '../db';
import type { Prisma } from '../generated/prisma/client';
import { invalidAnswers, isComplete, isVersion, missingAnswers, type EditBase, type Submission } from './brief';

/** All or nothing. False when this submission id was saved before; nothing is changed then. */
export async function saveClient(submission: Submission, userId: string): Promise<boolean> {
  const { id, name, timezone, currency, brief, pastPosts } = submission;
  const client = await db('web');
  return client.$transaction(async (tx) => {
    // Shorter than the client's own query limit, so the server gives up first and the rollback is clean.
    await tx.$executeRaw`set local statement_timeout = '1200ms'`;
    const added = await tx.$executeRaw`insert into clients (id, name, timezone, currency, created_by)
      values (${id}::uuid, ${name}, ${timezone}, ${currency}, ${userId}::uuid) on conflict (id) do nothing`;
    if (!added) return false;
    await tx.client_briefs.create({ data: { client_id: id, version: 1, data: brief as Prisma.InputJsonObject } });
    await tx.client_assets.createMany({
      data: pastPosts.map((body, index) => ({
        client_id: id,
        kind: 'past_post',
        title: `Past post ${String(index + 1).padStart(2, '0')}`,
        body,
      })),
    });
    return true;
  });
}

/**
 * Adds the next version, unless the newest one is confirmed, already says this, or is not the one edited.
 * The version right after the one edited already says this if its answers match: a resend can work out other
 * sources, after another website reading.
 * The lock on the client row makes saves take turns. Confirming must take the same lock.
 */
export async function saveBrief(clientId: string, version: number, brief: Record<string, unknown>) {
  const client = await db('web');
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`set local statement_timeout = '1200ms'`;
    await tx.$queryRaw`select 1 from clients where id = ${clientId}::uuid for no key update`;
    const [newest] = await tx.$queryRaw<{ version: number; confirmed: boolean; same: boolean; same_answers: boolean }[]>`
      select version, confirmed_at is not null as confirmed, data = ${JSON.stringify(brief)}::jsonb as same,
        data - 'sources' = ${JSON.stringify(brief)}::jsonb - 'sources' as same_answers
      from client_briefs where client_id = ${clientId}::uuid order by version desc limit 1`;
    if (newest?.confirmed) return { result: 'confirmed' as const };
    if (newest?.same || (newest?.version === version + 1 && newest.same_answers)) return { result: 'unchanged' as const, version: newest.version };
    if (!newest || newest.version !== version) return { result: 'stale' as const };
    await tx.client_briefs.create({ data: { client_id: clientId, version: version + 1, data: brief as Prisma.InputJsonObject } });
    return { result: 'saved' as const, version: version + 1 };
  });
}

/**
 * Confirms the brief with this id, only if it is this client's newest and passes the schema.
 * Takes the same lock as `saveBrief`, so that a save and a confirm take turns.
 */
export async function confirmBrief(clientId: string, briefId: string, userId: string) {
  const client = await db('web');
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`set local statement_timeout = '1200ms'`;
    await tx.$queryRaw`select 1 from clients where id = ${clientId}::uuid for no key update`;
    // Read again under the lock: the role may have been taken away since the request was let in.
    // Their row is held too, so it cannot be taken away before the update, where the database would refuse it.
    await tx.$queryRaw`select 1 from users where id = ${userId}::uuid for share`;
    const [person] = await tx.$queryRaw<{ allowed: boolean }[]>`select is_approver(${userId}::uuid) as allowed`;
    if (!person?.allowed) return { result: 'forbidden' as const };
    const row = await tx.client_briefs.findFirst({
      where: { id: briefId, client_id: clientId },
      select: { data: true, version: true, confirmed_at: true },
    });
    if (!row) return { result: 'not_found' as const };
    const newest = await tx.client_briefs.aggregate({ where: { client_id: clientId }, _max: { version: true } });
    if (newest._max.version !== row.version) return { result: 'stale' as const };
    if (row.confirmed_at) return { result: 'already' as const, version: row.version };
    const brief = row.data as Record<string, unknown>;
    if (!isComplete(brief)) return { result: 'incomplete' as const, missing: missingAnswers(brief), invalid: invalidAnswers(brief) };
    await tx.$executeRaw`update client_briefs set confirmed_by = ${userId}::uuid, confirmed_at = now()
      where id = ${briefId}::uuid and client_id = ${clientId}::uuid`;
    return { result: 'confirmed' as const, version: row.version };
  });
}

/** What `readEdit` compares an edit with. Null for an unknown client. */
export async function readEditBase(id: string, version: unknown): Promise<EditBase | null> {
  const found = await readClient(id);
  if (!found) return null;
  const client = await db('web');
  const row = isVersion(version)
    ? await client.client_briefs.findUnique({ where: { client_id_version: { client_id: id, version } }, select: { data: true } })
    : null;
  const brief = row?.data as Record<string, unknown> | undefined;
  return { currency: found.currency, brief, suggestions: brief ? suggestionsFor(brief, found.intake) : [] };
}

export async function listClients() {
  const client = await db('web');
  return client.clients.findMany({ select: { id: true, name: true, status: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
}

/** Null for an id that is unknown or not a UUID. */
export async function readClient(id: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  const client = await db('web');
  const found = await client.clients.findUnique({ where: { id }, select: { name: true, status: true, timezone: true, currency: true } });
  if (!found) return null;
  const brief = await client.client_briefs.findFirst({ where: { client_id: id }, orderBy: { version: 'desc' },
    select: { id: true, data: true, version: true, confirmed_at: true, users: { select: { name: true } } },
  });
  const posts = await client.client_assets.findMany({
    where: { client_id: id, kind: 'past_post' },
    orderBy: { title: 'asc' },
    select: { id: true, body: true },
  });
  const intake = await client.agent_runs.findFirst({
    where: { client_id: id, agent: 'intake', status: 'done' },
    orderBy: { created_at: 'desc' },
    select: { input: true, output: true },
  });
  return {
    ...found,
    intake,
    brief: (brief?.data ?? {}) as Record<string, unknown>,
    version: brief?.version,
    briefId: brief?.id,
    confirmed: Boolean(brief?.confirmed_at),
    confirmedBy: brief?.users?.name,
    confirmedAt: brief?.confirmed_at,
    posts,
  };
}
