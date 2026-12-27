import { connection } from 'next/server';
import { settings } from '../../auth/provider';

// The URL only picks from this list; its text is never shown.
const MESSAGES: Record<string, string> = {
  no_access: 'You have no access. Ask an owner of the platform for help.',
  try_again: 'Sign-in did not finish. Please try again.',
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  await connection(); // the settings are read for each request, never at build time
  const { message = '' } = await searchParams;
  return (
    <main>
      <h1>Sign in</h1>
      {Object.hasOwn(MESSAGES, message) && <p role="alert">{MESSAGES[message]}</p>}
      {settings() ? (
        <p>
          <a href="/auth/start">Sign in with Zoho</a>
        </p>
      ) : (
        <p>Sign-in is not set up. See START-HERE.md.</p>
      )}
    </main>
  );
}
