import Link from 'next/link';
import { notFound } from 'next/navigation';
import { suggestionsFor } from '../../../agents/intake';
import { requireRole } from '../../../auth/session';
import { answers, inWords, missingAnswers } from '../../../clients/brief';
import { fromCents } from '../../../clients/money';
import { readClient } from '../../../clients/save';
import { intakeStatus } from '../../../intake-queue';

function shown(path: string, value: unknown) {
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number' && path.endsWith('_cents')) return fromCents(value);
  return String(value);
}

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const person = await requireRole('viewer');
  const { id } = await params;
  const client = await readClient(id);
  if (!client) notFound();
  const suggestions = suggestionsFor(client.brief, client.intake);
  // The rest of the page works without the queue.
  const status = await intakeStatus(id).catch(() => 'unknown, because the job queue did not answer');
  const brief = Object.fromEntries(Object.entries(client.brief).filter(([key]) => key !== 'sources'));
  const sources = (client.brief.sources ?? {}) as Record<string, string>;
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
      {person.role !== 'viewer' && client.version && !client.confirmed && (
        <p>
          <Link href={`/clients/${id}/edit`}>Edit brief</Link>
        </p>
      )}
      <dl>
        {answers(brief).map(([path, value]) => (
          <div key={path}>
            <dt>{inWords(path)}</dt>
            <dd style={{ whiteSpace: 'pre-wrap' }}>{shown(path, value)}</dd>
            {sources[path] && <dd>Source: {sources[path]}</dd>}
          </div>
        ))}
      </dl>
      <h2>Suggestions</h2>
      {person.role !== 'viewer' && (
        <form method="post" action={`/api/clients/${id}/intake`}>
          <button type="submit">Read the website</button>
        </form>
      )}
      {status && <p>Latest reading: {status}.</p>}
      {suggestions.length === 0 && <p>No suggestions to show.</p>}
      <dl>
        {suggestions.map(({ field, value, quote }) => (
          <div key={field}>
            <dt>{inWords(field)}</dt>
            <dd style={{ whiteSpace: 'pre-wrap' }}>{shown(field, value)}</dd>
            <dd>
              Source: website. Quote: <q>{quote}</q>
            </dd>
          </div>
        ))}
      </dl>
      <h2>Missing required answers</h2>
      {missing.length === 0 && <p>Nothing is missing.</p>}
      <ul>
        {missing.map((path) => (
          <li key={path}>
            {inWords(path)}
            {suggestions.some((s) => s.field === path) && ' (suggestion to check)'}
          </li>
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
