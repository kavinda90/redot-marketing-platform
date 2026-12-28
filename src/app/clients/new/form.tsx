'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  Choice, FormSection, Input, PastPosts, SectionLinks, Summary, briefNames, errorsByName, readAnswers, sections, type Reply,
} from '../fields';

const SECTIONS = sections();
const ON_FORM = new Map([
  ...briefNames(SECTIONS),
  ['name', 'name'],
  ['timezone', 'timezone'],
  ['pastPosts', 'pastPosts'],
  ['brief.business.website', 'website'],
  ['brief.budget.currency', 'currency'],
]);
const TITLES = ['Client', ...SECTIONS.map(([title]) => title), 'Examples of their posts'];

function read(data: FormData) {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  // The server drops what is blank.
  const brief = readAnswers(data, SECTIONS, { business: { website: text('website') }, budget: { currency: text('currency') } });
  const pastPosts = text('pastPosts').split(/^[ \t]*---[ \t]*$/m).filter((post) => post.trim());
  return { name: text('name'), timezone: text('timezone'), brief, pastPosts };
}

interface Props {
  submissionId: string;
  timezones: string[];
  currencies: string[];
}

interface Result extends Reply {
  id?: string;
}

const UNSENT = 'No reply came, so this may not have been saved. It is safe to send it again.';

export function ClientForm({ submissionId, timezones, currencies }: Props) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const errors = errorsByName(ON_FORM, result);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = JSON.stringify({ submissionId, ...read(new FormData(event.currentTarget)) });
    setSending(true);
    setResult(null);
    try {
      const response = await fetch('/api/clients', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      const reply = await response.json();
      // A full load, so that Back fetches the form again with a new id instead of restoring this one.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (response.status === 201) return window.location.assign(`/clients/${reply.id}`);
      setResult(
        reply.alreadySaved
          ? { id: reply.id, message: 'This was already saved. Check the details: later changes were not saved.' }
          : reply,
      );
    } catch {
      setResult({ message: UNSENT });
    }
    setSending(false);
  }

  return (
    // "post", so that answers never reach the address bar if the script has not loaded.
    <form method="post" onSubmit={submit} className="form">
      <p>Do not paste passwords or customers&apos; personal details.</p>
      <p>To save, fill in the client name, website, timezone and currency. The rest can wait.</p>
      <SectionLinks titles={TITLES} />
      <FormSection title="Client">
        <Input field={['name', 'Client name']} error={errors.name} required />
        <Input field={['website', 'Website', 'url']} error={errors.website} required />
        <Choice name="timezone" label="Timezone" options={timezones} error={errors.timezone} />
        <Choice name="currency" label="Currency" options={currencies} error={errors.currency} />
      </FormSection>
      {SECTIONS.map(([title, fields]) => (
        <FormSection key={title} title={title}>
          {fields.map((field) => (
            <Input key={field[0]} field={field} error={errors[field[0]]} />
          ))}
        </FormSection>
      ))}
      <FormSection title="Examples of their posts">
        <PastPosts error={errors.pastPosts} />
      </FormSection>
      {result && (
        <Summary reply={result} onForm={ON_FORM} shown={SECTIONS} neutral={Boolean(result.id)}>
          {result.id && <Link href={`/clients/${result.id}`}>Open the client</Link>}
        </Summary>
      )}
      <button type="submit" className="button primary" disabled={sending}>
        {sending ? 'Saving…' : 'Save draft'}
      </button>
    </form>
  );
}
