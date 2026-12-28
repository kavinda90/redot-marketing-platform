import Link from 'next/link';
import { requireRole } from '../../auth/session';
import { listClients } from '../../clients/save';
import { Shell } from '../shell';

export default async function ClientsPage() {
  const person = await requireRole('viewer');
  const clients = await listClients();
  return (
    <Shell person={person} current="/clients">
      <div className="title">
        <h1>Clients</h1>
        {person.role !== 'viewer' && (
          <Link href="/clients/new" className="button primary">
            Submit a client
          </Link>
        )}
      </div>
      {clients.length === 0 && (
        <p>
          No clients yet.{person.role !== 'viewer' && ' Submit a client to start their brief.'}
        </p>
      )}
      <ul className="rows">
        {clients.map((client) => (
          <li key={client.id}>
            <Link href={`/clients/${client.id}`}>{client.name}</Link> <span className="small">{client.status}</span>
          </li>
        ))}
      </ul>
    </Shell>
  );
}
