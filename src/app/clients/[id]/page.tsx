import Link from 'next/link';
import { notFound } from 'next/navigation';
import { suggestionsFor } from '../../../agents/intake';
import { requireRole } from '../../../auth/session';
import { answers, progress } from '../../../clients/brief';
import { fromCents } from '../../../clients/money';
import { listCampaigns } from '../../../clients/plans';
import { readClient } from '../../../clients/save';
import { intakeStatus } from '../../../intake-queue';
import { Panel, Progress } from '../../parts';
import { Shell } from '../../shell';
import { Question } from '../fields';

/** The form's sections, by the first part of a path. */
const SECTIONS: [title: string, keys: string[]][] = [
  ['Business', ['business']],
  ['Goal', ['goal']],
  ['Audience', ['audience']],
  ['Offers', ['offers']],
  ['Budget', ['budget']],
  ['Brand', ['brand']],
  ['Channels', ['channels']],
  ['Measurement and rules', ['measurement', 'rules']],
  ['Capacity', ['capacity']],
];
const sectionOf = (path: string) => SECTIONS.find(([, keys]) => keys.includes(path.split('.')[0]!));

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
  const { missing, answered, total } = progress(client.brief);
  const saved = answers(brief);
  const campaigns = await listCampaigns(id);
  return (
    <Shell person={person} current="/clients">
      <p>
        <Link href="/clients">All clients</Link>
      </p>
      <div className="title">
        <h1>{client.name}</h1>
        {person.role !== 'viewer' && client.version && !client.confirmed && (
          <Link href={`/clients/${id}/edit`} className="button primary">
            Edit brief
          </Link>
        )}
      </div>
      <p className="small">
        Status: {client.status}. Timezone: {client.timezone}. Currency: {client.currency}.
      </p>
      <div className="columns">
        <div className="todo-column">
          <Panel title="Missing required answers" todo={missing.length > 0}>
            <Progress label="Required answers" value={answered} max={total} />
            {missing.length === 0 && <p>Nothing is missing.</p>}
            <ul className="rows">
              {missing.map((path) => (
                <li key={path}>
                  <Question path={path} /> <span className="small">{sectionOf(path)?.[0]}</span>
                  {suggestions.some((s) => s.field === path) && ' (suggestion to check)'}
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Campaigns">
            {campaigns.length === 0 && <p>No campaigns yet.</p>}
            <ul className="rows">
              {campaigns.map((campaign) => (
                <li key={campaign.id}>
                  <Link href={`/clients/${id}/campaigns/${campaign.id}`}>{campaign.name}</Link>
                  <span className="small block">
                    {campaign.plan ? `Version ${campaign.plan.version}, ${campaign.plan.state}` : 'No plan yet'}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Suggestions">
            {person.role !== 'viewer' && (
              <form method="post" action={`/api/clients/${id}/intake`}>
                <button type="submit">Read the website</button>
              </form>
            )}
            {status && <p className={status.startsWith('failed') ? 'wrong' : undefined}>Latest reading: {status}.</p>}
            {status === 'waiting' && <p>Reload this page to see the result.</p>}
            {suggestions.length === 0 && <p>No suggestions to show.</p>}
            <dl className="record">
              {suggestions.map(({ field, value, quote }) => (
                <div key={field}>
                  <dt>
                    <Question path={field} />
                  </dt>
                  <dd>{shown(field, value)}</dd>
                  <dd className="small">
                    Source: website. Quote: <q>{quote}</q>
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>
        </div>
        <div className="record-column">
          <h2>Draft brief</h2>
          {SECTIONS.map(([title]) => {
            const rows = saved.filter(([path]) => sectionOf(path)?.[0] === title);
            if (rows.length === 0) return null;
            return (
              <section key={title}>
                <h3>{title}</h3>
                <dl className="record wide-record">
                  {rows.map(([path, value]) => (
                    <div key={path}>
                      <dt>
                        <Question path={path} />
                      </dt>
                      <dd>{shown(path, value)}</dd>
                      {sources[path] && <dd className="small">Source: {sources[path]}</dd>}
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
          <h2>Past posts</h2>
          {client.posts.length === 0 && <p>None.</p>}
          {client.posts.map((post) => (
            <p key={post.id} className="post">
              {post.body}
            </p>
          ))}
        </div>
      </div>
    </Shell>
  );
}
