'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Choice, Input, labelFor, readAnswers, sections } from '../fields';

const SECTIONS = sections();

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

interface Result {
  message: string;
  fields?: Record<string, string>;
  id?: string;
}

const UNSENT = 'No reply came, so this may not have been saved. It is safe to send it again.';

export function ClientForm({ submissionId, timezones, currencies }: Props) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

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
    <form method="post" onSubmit={submit}>
      <p>Do not paste passwords or customers&apos; personal details.</p>
      <p>
        <label>
          Client name <input name="name" required />
        </label>
      </p>
      <p>
        <label>
          Website <input name="website" required />
        </label>
      </p>
      <p>
        <Choice name="timezone" label="Timezone" options={timezones} />
      </p>
      <p>
        <Choice name="currency" label="Currency" options={currencies} />
      </p>
      {SECTIONS.map(([title, fields]) => (
        <section key={title}>
          <h2>{title}</h2>
          {fields.map((field) => (
            <Input key={field[0]} field={field} />
          ))}
        </section>
      ))}
      <p>
        <label>
          Past posts (put a line holding only --- between posts) <textarea name="pastPosts" rows={8} />
        </label>
      </p>
      {result && (
        <div role="alert">
          <p>
            {result.message} {result.id && <Link href={`/clients/${result.id}`}>Open the client</Link>}
          </p>
          <ul>
            {Object.entries(result.fields ?? {}).map(([path, message]) => (
              <li key={path}>
                {labelFor(path)}: {message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <button type="submit" disabled={sending}>
        Save draft
      </button>
    </form>
  );
}
