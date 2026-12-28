import Link from 'next/link';
import { requireRole } from '../auth/session';
import { Notice } from './parts';
import { Shell } from './shell';

export default async function HomePage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const person = await requireRole('viewer');
  const { message } = await searchParams;
  return (
    <Shell person={person} current="/">
      <h1>Redot marketing platform</h1>
      {message === 'forbidden' && <Notice wrong>Your role does not allow that.</Notice>}
      <p>
        Signed in as {person.name}. Role: {person.role}.
      </p>
      <ul className="rows home">
        <li>
          <Link href="/clients">Clients</Link>
          <span className="small">Every client and their brief</span>
        </li>
        {person.role === 'owner' && (
          <li>
            <Link href="/staff">Staff</Link>
            <span className="small">Who may sign in, and their role</span>
          </li>
        )}
      </ul>
    </Shell>
  );
}
