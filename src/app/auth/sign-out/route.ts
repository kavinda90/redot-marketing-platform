import type { NextRequest } from 'next/server';
import { cookieOptions, redirectTo } from '../../../auth/http';
import { settings } from '../../../auth/provider';
import { SESSION_COOKIE, endSession } from '../../../auth/session';

export async function POST(request: NextRequest) {
  const config = settings();
  // Another site can post a form here, but cannot send our Origin.
  if (!config || request.headers.get('origin') !== config.appUrl.origin) return new Response(null, { status: 403 });
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  try {
    if (token) await endSession(token);
  } catch {
    // The cookie is kept, so the person can try again.
    console.error('sign-out: the database did not answer');
    return new Response('Sign-out failed. Please try again.', { status: 503 });
  }
  const response = redirectTo('/sign-in', config);
  response.cookies.set(SESSION_COOKIE, '', cookieOptions(config, '/', 0));
  return response;
}
