// Saves an edit of a draft brief as a new version.
import type { NextRequest } from 'next/server';
import { checkRole } from '../../../../../auth/session';
import { readEdit } from '../../../../../clients/brief';
import { FAILED, readRequest, reply } from '../../../../../clients/request';
import { readEditBase, saveBrief } from '../../../../../clients/save';

const STALE = 'The brief has changed since you opened it, so nothing was saved.';
const CONFIRMED = 'This brief is confirmed, so it cannot be changed. Nothing was saved.';

// Nothing here logs what was sent, or a database error, which can quote it.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sent = await readRequest(request, 'This is over 1 MB. Shorten the answers.', (token) =>
    checkRole(token, 'approver'),
  );
  if ('refused' in sent) return sent.refused;
  const id = (await params).id.toLowerCase();

  try {
    const base = await readEditBase(id, (sent.body as { version?: unknown } | null)?.version);
    if (!base) return reply(404, { message: 'There is no such client.' });
    const read = readEdit(sent.body, base);
    if ('fields' in read) return reply(400, { message: 'Nothing was saved. Check these fields.', fields: read.fields });

    const saved = await saveBrief(id, read.version, read.brief);
    if (saved.result === 'saved') return reply(201, { version: saved.version });
    if (saved.result === 'unchanged') return reply(200, { version: saved.version, alreadySaved: true });
    return reply(409, { message: saved.result === 'confirmed' ? CONFIRMED : STALE });
  } catch {
    console.error('save brief: the database did not save it');
    return reply(503, { message: FAILED });
  }
}
