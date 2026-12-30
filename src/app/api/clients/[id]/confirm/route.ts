// Confirms the brief the person was shown, which locks it.
import type { NextRequest } from 'next/server';
import { checkRole } from '../../../../../auth/session';
import { readRequest, reply } from '../../../../../clients/request';
import { confirmBrief } from '../../../../../clients/save';

const FAILED = 'The database did not answer, so this brief may have been confirmed. It is safe to confirm it again.';
const NOT_FOUND = 'This brief was not found, so nothing was confirmed.';
const STALE = 'The brief has changed since you opened this page, so nothing was confirmed.';
const INCOMPLETE = 'This brief is not complete, so it was not confirmed. Reload the page to see what it needs.';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Nothing here logs what was sent, or a database error, which can quote the brief.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sent = await readRequest(request, 'This is over 1 MB.', (token) => checkRole(token, 'approver'), FAILED);
  if ('refused' in sent) return sent.refused;
  const id = (await params).id;

  const body = (sent.body ?? {}) as { briefId?: unknown };
  const { briefId } = body;
  if (typeof briefId !== 'string' || !UUID.test(briefId) || Object.keys(body).length !== 1) {
    return reply(400, { message: 'Reload the page and try again.' });
  }
  if (!UUID.test(id)) return reply(404, { message: NOT_FOUND });

  try {
    const done = await confirmBrief(id, briefId, sent.person.id);
    switch (done.result) {
      case 'confirmed':
        return reply(200, { version: done.version });
      case 'already':
        return reply(200, { version: done.version, alreadyConfirmed: true });
      case 'forbidden':
        return reply(403, { message: 'Your role does not allow that.' });
      case 'not_found':
        return reply(404, { message: NOT_FOUND });
      case 'stale':
        return reply(409, { message: STALE });
      case 'incomplete':
        return reply(400, { message: INCOMPLETE, missing: done.missing, invalid: done.invalid });
    }
  } catch {
    console.error('confirm brief: the database did not confirm it');
    return reply(503, { message: FAILED });
  }
}
