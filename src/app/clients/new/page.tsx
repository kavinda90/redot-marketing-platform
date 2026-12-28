import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { requireRole } from '../../../auth/session';
import { currencies, timezones } from '../../../clients/brief';
import { ClientForm } from './form';
import { Shell } from '../../shell';

export default async function NewClientPage() {
  const person = await requireRole('approver');
  return (
    <Shell person={person} current="/clients">
      <div className="form-page">
        <p>
          <Link href="/clients">All clients</Link>
        </p>
        <h1>Submit a client</h1>
        <ClientForm submissionId={randomUUID()} timezones={timezones()} currencies={currencies()} />
      </div>
    </Shell>
  );
}
