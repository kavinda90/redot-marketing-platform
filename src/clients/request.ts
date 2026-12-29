// The checks every JSON route that changes a client makes before it looks at what was sent.
import type { NextRequest } from 'next/server';
import { settings } from '../auth/provider';
import { SESSION_COOKIE, type checkRole, type Person } from '../auth/session';

const MAX_BYTES = 1_048_576;
export const FAILED = 'The database did not answer, so this may not have been saved. It is safe to send it again.';

export const reply = (status: number, body: object) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/**
 * A permitted request from our own pages, or the reply that refuses it. Each route passes its own role check,
 * so that the route's file shows who may call it.
 */
export async function readRequest(
  request: NextRequest,
  tooLarge: string,
  check: (token: string) => ReturnType<typeof checkRole>,
  failed = FAILED,
): Promise<{ person: Person; body: unknown } | { refused: Response }> {
  const refuse = (status: number, message: string) => ({ refused: reply(status, { message }) });
  const config = settings();
  // Another site can post here, but cannot send our Origin.
  if (!config || request.headers.get('origin') !== config.appUrl.origin) return refuse(403, 'This request was refused.');

  let person;
  try {
    person = await check(request.cookies.get(SESSION_COOKIE)?.value ?? '');
  } catch {
    return refuse(503, failed);
  }
  if (person === 'forbidden') return refuse(403, 'Your role does not allow that.');
  if (person === 'signed_out') return refuse(401, 'You are signed out. Sign in again in another tab, then send this again.');

  const length = request.headers.get('content-length');
  if (length === null) return refuse(411, 'The request must say how long it is.');
  if (Number(length) > MAX_BYTES) return refuse(413, tooLarge);

  try {
    return { person, body: JSON.parse(await request.text()) as unknown };
  } catch {
    return refuse(400, 'The request is not valid JSON.');
  }
}
