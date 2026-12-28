import Link from 'next/link';
import { notFound } from 'next/navigation';
import { suggestionsFor } from '../../../../agents/intake';
import { requireRole } from '../../../../auth/session';
import { missingAnswers } from '../../../../clients/brief';
import { readClient } from '../../../../clients/save';
import { EditForm } from './form';
import { Shell } from '../../../shell';

export default async function EditBriefPage({ params }: { params: Promise<{ id: string }> }) {
  const person = await requireRole('approver');
  const { id } = await params;
  const client = await readClient(id);
  if (!client) notFound();
  const brief = Object.fromEntries(Object.entries(client.brief).filter(([key]) => key !== 'sources'));
  return (
    <Shell person={person} current="/clients">
      <p>
        <Link href={`/clients/${id}`}>Back to the client</Link>
      </p>
      <h1>Edit brief: {client.name}</h1>
      {client.confirmed || !client.version ? (
        <p>There is no draft brief to edit.</p>
      ) : (
        <EditForm
          id={id}
          version={client.version}
          brief={brief}
          missing={missingAnswers(client.brief)}
          suggestions={suggestionsFor(client.brief, client.intake)}
        />
      )}
    </Shell>
  );
}
