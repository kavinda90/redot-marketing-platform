import { connection } from 'next/server';
import { ATTEMPT_COOKIE, cookieOptions, redirectTo } from '../../../auth/http';
import { errorCode, settings, startSignIn } from '../../../auth/provider';

export async function GET() {
  await connection(); // the settings are read for each request, never at build time
  const config = settings();
  if (!config) return redirectTo('/sign-in', null);
  try {
    const { url, attempt } = await startSignIn(config);
    const response = redirectTo(url.href, config);
    response.cookies.set(ATTEMPT_COOKIE, JSON.stringify(attempt), cookieOptions(config, '/auth', 600));
    return response;
  } catch (error) {
    console.error(`sign-in failed at the start: ${errorCode(error)}`);
    return redirectTo('/sign-in?message=try_again', config);
  }
}
