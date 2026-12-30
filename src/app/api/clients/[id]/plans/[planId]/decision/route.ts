// Approves, rejects or sends back one campaign plan.
import type { NextRequest } from 'next/server';
import { checkRole } from '../../../../../../../auth/session';
import { FAILED, readRequest, reply } from '../../../../../../../clients/request';
import { decidePlan, readDecision } from '../../../../../../../policy/plan-decision';

const STALE = 'This plan has already been decided or has changed. Nothing was saved. Reload the page.';
const DAMAGED = 'This plan is damaged, so it cannot be approved. Nothing was saved.';

// Nothing here logs what was sent, or a database error, which can quote it.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; planId: string }> }) {
  const sent = await readRequest(request, 'This is over 1 MB. Shorten the note.', (token) => checkRole(token, 'approver'));
  if ('refused' in sent) return sent.refused;
  const read = readDecision(sent.body);
  if ('message' in read) return reply(400, read);
  const { id, planId } = await params;

  try {
    const decided = await decidePlan(id.toLowerCase(), planId.toLowerCase(), sent.person.id, read.decision, read.note);
    if (decided.result === 'missing') return reply(404, { message: 'There is no such plan.' });
    if (decided.result === 'stale') return reply(409, { message: STALE });
    if (decided.result === 'damaged') return reply(409, { message: DAMAGED });
    return reply(200, { state: decided.state, ...(decided.result === 'repeat' ? { alreadySaved: true } : {}) });
  } catch {
    console.error('decide plan: the database did not save it');
    return reply(503, { message: FAILED });
  }
}
