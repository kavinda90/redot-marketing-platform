import Link from 'next/link';
import { requireRole } from '../auth/session';

export default async function HomePage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const person = await requireRole('viewer');
  const { message } = await searchParams;
  return (
    <main>
      <h1>Redot marketing platform</h1>
      {message === 'forbidden' && <p role="alert">Your role does not allow that.</p>}
      <p>
        Signed in as {person.name}. Role: {person.role}.
      </p>
      <p>
        <Link href="/clients">Clients</Link>
      </p>
      {person.role === 'owner' && (
        <p>
          <Link href="/staff">Staff</Link>
        </p>
      )}
      <form method="post" action="/auth/sign-out">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
