import type { NextRequest } from 'next/server';
import { settings } from '../../../auth/provider';
import { SESSION_COOKIE, checkRole } from '../../../auth/session';
import { readSubmission } from '../../../clients/brief';
import { saveClient } from '../../../clients/save';
import { db } from '../../../db';

const MAX_BYTES = 1_048_576;
const FAILED = 'The database did not answer, so this may not have been saved. It is safe to send it again.';

const reply = (status: number, body: object) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

// Nothing here logs what was sent, or a database error, which can quote it.
export async function POST(request: NextRequest) {
  const config = settings();
  // Another site can post here, but cannot send our Origin.
  if (!config || request.headers.get('origin') !== config.appUrl.origin) return reply(403, { message: 'This request was refused.' });

  const person = await checkRole(request.cookies.get(SESSION_COOKIE)?.value ?? '', 'approver');
  if (person === 'forbidden') return reply(403, { message: 'Your role does not allow that.' });
  if (person === 'signed_out') {
    // checkRole also says this when the database is down, which must not read as signed out.
    try {
      await (await db('web')).$queryRaw`select 1`;
    } catch {
      return reply(503, { message: FAILED });
    }
    return reply(401, { message: 'You are signed out. Sign in again in another tab, then send this again.' });
  }

  const length = request.headers.get('content-length');
  if (length === null) return reply(411, { message: 'The request must say how long it is.' });
  if (Number(length) > MAX_BYTES) return reply(413, { message: 'This is over 1 MB. Send fewer or shorter past posts.' });

  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return reply(400, { message: 'The request is not valid JSON.' });
  }
  const read = readSubmission(body);
  if ('fields' in read) return reply(400, { message: 'Nothing was saved. Check these fields.', fields: read.fields });

  try {
    const { id } = read.submission;
    return (await saveClient(read.submission, person.id)) ? reply(201, { id }) : reply(200, { id, alreadySaved: true });
  } catch {
    console.error('submit client: the database did not save it');
    return reply(503, { message: FAILED });
  }
}
