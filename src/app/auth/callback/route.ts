import type { NextRequest } from 'next/server';
import { ATTEMPT_COOKIE, cookieOptions, redirectTo } from '../../../auth/http';
import { errorCode, finishSignIn, settings, type Attempt, type Settings } from '../../../auth/provider';
import { SESSION_COOKIE, SESSION_SECONDS, signIn } from '../../../auth/session';

export async function GET(request: NextRequest) {
  const config = settings();
  if (!config) return redirectTo('/sign-in', null);
  const response = await answer(request, config);
  response.cookies.set(ATTEMPT_COOKIE, '', cookieOptions(config, '/auth', 0));
  return response;
}

async function answer(request: NextRequest, config: Settings) {
  const tryAgain = (reason: string) => {
    console.warn(`sign-in failed: ${reason}`);
    return redirectTo('/sign-in?message=try_again', config);
  };
  const attempt = readAttempt(request.cookies.get(ATTEMPT_COOKIE)?.value);
  if (!attempt) return tryAgain('no_attempt_cookie');
  if (request.nextUrl.searchParams.get('state') !== attempt.state) return tryAgain('wrong_state');
  try {
    const claims = await finishSignIn(config, request.nextUrl.search, attempt);
    const result = await signIn(claims, config.domain);
    if ('refused' in result) {
      console.warn(`sign-in refused: ${result.refused}`);
      return redirectTo('/sign-in?message=no_access', config);
    }
    const response = redirectTo('/', config);
    response.cookies.set(SESSION_COOKIE, result.token, cookieOptions(config, '/', SESSION_SECONDS));
    return response;
  } catch (error) {
    return tryAgain(errorCode(error));
  }
}

function readAttempt(value: string | undefined): Attempt | null {
  try {
    const { state, nonce, verifier } = JSON.parse(value ?? '') as Attempt;
    return [state, nonce, verifier].every((part) => typeof part === 'string' && part) ? { state, nonce, verifier } : null;
  } catch {
    return null;
  }
}
