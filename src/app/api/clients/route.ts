import type { NextRequest } from 'next/server';
import { checkRole } from '../../../auth/session';
import { readSubmission } from '../../../clients/brief';
import { FAILED, readRequest, reply } from '../../../clients/request';
import { saveClient } from '../../../clients/save';

// Nothing here logs what was sent, or a database error, which can quote it.
export async function POST(request: NextRequest) {
  const sent = await readRequest(request, 'This is over 1 MB. Send fewer or shorter past posts.', (token) =>
    checkRole(token, 'approver'),
  );
  if ('refused' in sent) return sent.refused;
  const read = readSubmission(sent.body);
  if ('fields' in read) return reply(400, { message: 'Nothing was saved. Check these fields.', fields: read.fields });

  try {
    const { id } = read.submission;
    return (await saveClient(read.submission, sent.person.id)) ? reply(201, { id }) : reply(200, { id, alreadySaved: true });
  } catch {
    console.error('submit client: the database did not save it');
    return reply(503, { message: FAILED });
  }
}
