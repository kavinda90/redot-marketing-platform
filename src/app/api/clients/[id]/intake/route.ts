// The "Read the website" button. A plain form POST with no fields.
import type { NextRequest } from 'next/server';
import { redirectTo } from '../../../../../auth/http';
import { settings } from '../../../../../auth/provider';
import { SESSION_COOKIE, checkRole } from '../../../../../auth/session';
import { readClient } from '../../../../../clients/save';
import { requestIntake } from '../../../../../intake-queue';
import { refusal } from '../../../../refusal';

const SIGN_IN = { href: '/sign-in', label: 'Go to sign in' };
const ALL = { href: '/clients', label: 'All clients' };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FAILED = 'The database did not answer. Go back and try again.';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id.toLowerCase();
  // Only a UUID goes into a link.
  const back = UUID.test(id) ? { href: `/clients/${id}`, label: 'Back to the client' } : ALL;
  const config = settings();
  if (!config || request.headers.get('origin') !== config.appUrl.origin) return refusal(403, 'This request was refused.', back);
  try {
    const person = await checkRole(request.cookies.get(SESSION_COOKIE)?.value ?? '', 'approver');
    if (person === 'forbidden') return refusal(403, 'Your role does not allow that.', back);
    if (person === 'signed_out') return refusal(401, 'You are signed out.', SIGN_IN);
    if (!(await readClient(id))) return refusal(404, 'There is no such client.', ALL);
    await requestIntake(id);
  } catch {
    console.error('read website: the job was not queued');
    return refusal(503, FAILED, back);
  }
  return redirectTo(`/clients/${id}`, config);
}
