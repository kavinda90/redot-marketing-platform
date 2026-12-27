// Redirects and cookies for the sign-in routes. The address comes from APP_URL, never from the request.
import { NextResponse } from 'next/server';
import type { Settings } from './provider';

export const ATTEMPT_COOKIE = 'rmp_attempt';

export function redirectTo(path: string, config: Settings | null) {
  const location = config ? new URL(path, config.appUrl).href : path;
  return new NextResponse(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

export const cookieOptions = (config: Settings, path: string, maxAge: number) => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: config.appUrl.protocol === 'https:',
  path,
  maxAge,
});
