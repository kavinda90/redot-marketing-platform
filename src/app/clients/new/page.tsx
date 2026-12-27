import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { requireRole } from '../../../auth/session';
import { currencies, timezones } from '../../../clients/brief';
import { ClientForm } from './form';

export default async function NewClientPage() {
  await requireRole('approver');
  return (
    <main>
      <p>
        <Link href="/clients">All clients</Link>
      </p>
      <h1>Submit a client</h1>
      <ClientForm submissionId={randomUUID()} timezones={timezones()} currencies={currencies()} />
    </main>
  );
}
