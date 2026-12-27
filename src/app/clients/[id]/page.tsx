import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole } from '../../../auth/session';
import { answers, inWords, missingAnswers } from '../../../clients/brief';
import { readClient } from '../../../clients/save';

function shown(path: string, value: unknown) {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number' && path.endsWith('_cents')) {
    return `${Math.trunc(value / 100)}.${String(value % 100).padStart(2, '0')}`;
  }
  return String(value);
}

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  await requireRole('viewer');
  const client = await readClient((await params).id);
  if (!client) notFound();
  const brief = Object.fromEntries(Object.entries(client.brief).filter(([key]) => key !== 'sources'));
  const missing = missingAnswers(client.brief);
  return (
    <main>
      <p>
        <Link href="/clients">All clients</Link>
      </p>
      <h1>{client.name}</h1>
      <p>
        Status: {client.status}. Timezone: {client.timezone}. Currency: {client.currency}.
      </p>
      <h2>Draft brief</h2>
      <dl>
        {answers(brief).map(([path, value]) => (
          <div key={path}>
            <dt>{inWords(path)}</dt>
            <dd style={{ whiteSpace: 'pre-wrap' }}>{shown(path, value)}</dd>
          </div>
        ))}
      </dl>
      <h2>Missing required answers</h2>
      {missing.length === 0 && <p>Nothing is missing.</p>}
      <ul>
        {missing.map((path) => (
          <li key={path}>{inWords(path)}</li>
        ))}
      </ul>
      <h2>Past posts</h2>
      {client.posts.length === 0 && <p>None.</p>}
      {client.posts.map((post) => (
        <p key={post.id} style={{ whiteSpace: 'pre-wrap' }}>
          {post.body}
        </p>
      ))}
    </main>
  );
}
