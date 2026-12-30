import type { NextRequest } from 'next/server';
import { redirectTo } from '../../../auth/http';
import { settings } from '../../../auth/provider';
import { SESSION_COOKIE, checkRole } from '../../../auth/session';
import { changeStaff, readChange } from '../../../staff';
import { refusal } from '../../refusal';

const UNSURE = 'The database did not answer, so this change may not have been saved. Check the list before trying again.';
const SIGN_IN = { href: '/sign-in', label: 'Go to sign in' };
const HOME = { href: '/', label: 'Go to the home page' };
const STAFF = { href: '/staff', label: 'Back to staff' };

// Nothing here logs what was sent, or a database error, which can quote it.
export async function POST(request: NextRequest) {
  const config = settings();
  // Another site can post a form here, but cannot send our Origin.
  if (!config || request.headers.get('origin') !== config.appUrl.origin) return refusal(403, 'This request was refused.', STAFF);

  try {
    const person = await checkRole(request.cookies.get(SESSION_COOKIE)?.value ?? '', 'owner');
    if (person === 'signed_out') return refusal(401, 'You are signed out.', SIGN_IN);
    if (person === 'forbidden') return refusal(403, 'Your role does not allow that.', HOME);

    const form = await request.formData().catch(() => new FormData());
    const change = readChange(form, config.domain);
    const outcome = typeof change === 'string' ? change : await changeStaff(person.id, change);
    if (outcome === 'not_owner') return refusal(403, 'Your role does not allow that.', HOME);
    return redirectTo(`/staff?message=${outcome}`, config);
  } catch {
    console.error('staff change: the database did not answer');
    return refusal(503, UNSURE, STAFF);
  }
}
