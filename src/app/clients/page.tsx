import Link from 'next/link';
import { requireRole } from '../../auth/session';
import { listClients } from '../../clients/save';

export default async function ClientsPage() {
  const person = await requireRole('viewer');
  const clients = await listClients();
  return (
    <main>
      <h1>Clients</h1>
      {person.role !== 'viewer' && (
        <p>
          <Link href="/clients/new">Submit a client</Link>
        </p>
      )}
      <ul>
        {clients.map((client) => (
          <li key={client.id}>
            <Link href={`/clients/${client.id}`}>{client.name}</Link>: {client.status}
          </li>
        ))}
      </ul>
    </main>
  );
}
