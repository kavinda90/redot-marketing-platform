// Saving a submitted client, and reading clients back.
import { db } from '../db';
import type { Prisma } from '../generated/prisma/client';
import type { Submission } from './brief';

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
  const brief = await client.client_briefs.findFirst({ where: { client_id: id }, orderBy: { version: 'desc' }, select: { data: true } });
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
  return { ...found, intake, brief: (brief?.data ?? {}) as Record<string, unknown>, posts };
}
