'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { toCents } from '../../../clients/money';

type Kind = 'text' | 'long' | 'list' | 'number' | 'money' | 'date' | 'yesno' | 'channels' | 'outcome';
type Field = [path: string, label: string, kind?: Kind];

const offer = (index: number): Field[] => [
  [`offers.${index}.name`, `Offer ${index + 1}: name`],
  [`offers.${index}.details`, `Offer ${index + 1}: details`, 'long'],
  [`offers.${index}.valid_until`, `Offer ${index + 1}: valid until`, 'date'],
];

// Paths are those of the brief schema.
const SECTIONS: [string, Field[]][] = [
  ['Business', [
    ['business.what_they_sell', 'What they sell', 'long'],
    ['business.industry', 'Industry'],
    ['business.markets', 'Countries and cities served', 'list'],
    ['business.why_customers_choose_them', 'Why customers choose them', 'list'],
  ]],
  ['Goal', [
    ['goal.outcome', 'Outcome wanted', 'outcome'],
    ['goal.metric', 'The one number that decides success'],
    ['goal.current_value', 'Current value', 'number'],
    ['goal.target_value', 'Target value', 'number'],
    ['goal.deadline', 'Deadline', 'date'],
    ['goal.value_per_result_cents', 'Value of one lead, sale or booking', 'money'],
  ]],
  ['Audience', [
    ['audience.0.who', 'Who they are', 'long'],
    ['audience.0.problem', 'Their problem', 'long'],
  ]],
  ['Offers', [0, 1, 2].flatMap(offer)],
  ['Budget', [['budget.monthly_ads_cents', 'Monthly ad budget', 'money']]],
  ['Brand', [
    ['brand.voice', 'Voice', 'long'],
    ['brand.avoid', 'Things to avoid', 'list'],
  ]],
  ['Channels', [
    ['channels.available', 'Channels available', 'channels'],
    ['channels.past_results', 'Past results', 'long'],
    ['channels.email_list_size', 'Email list size', 'number'],
  ]],
  ['Measurement and rules', [
    ['measurement.conversion_tracking_checked', 'Conversion tracking tested', 'yesno'],
    ['rules.banned_claims', 'Banned claims', 'list'],
    ['rules.regulated_industry', 'Regulated industry', 'yesno'],
    ['rules.industry_rules', 'Industry rules', 'list'],
  ]],
  ['Capacity', [['capacity.approvals_per_week', 'Approvals the client can give per week', 'number']]],
];

const CHANNELS = ['facebook', 'instagram', 'blog', 'email', 'meta_ads'];
const OUTCOMES = ['leads', 'sales', 'bookings', 'awareness', 'retention'];
const LABELS: Record<string, string> = Object.fromEntries([
  ['name', 'Client name'],
  ['timezone', 'Timezone'],
  ['pastPosts', 'Past posts'],
  ['brief.business.website', 'Website'],
  ['brief.budget.currency', 'Currency'],
  ...SECTIONS.flatMap(([, fields]) => fields.map(([path, label]) => [`brief.${path}`, label])),
]);
// A message about one item of a list is shown under the list's label.
const labelFor = (path: string) => LABELS[path] ?? LABELS[path.replace(/\.\d+$/, '')] ?? path;

const lines = (text: string) => text.split('\n').filter((line) => line.trim());

/** Puts an answer at its path. An unanswered question is left out. */
function put(brief: Record<string, unknown>, path: string, value: unknown) {
  if (value === '' || (Array.isArray(value) && value.length === 0)) return;
  const keys = path.split('.');
  let at = brief;
  keys.slice(0, -1).forEach((key, index) => {
    at = (at[key] ??= /^\d+$/.test(keys[index + 1]!) ? [] : {}) as Record<string, unknown>;
  });
  at[keys.at(-1)!] = value;
}

function read(data: FormData) {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const brief: Record<string, unknown> = {};
  put(brief, 'business.website', text('website'));
  put(brief, 'budget.currency', text('currency'));
  for (const [path, , kind] of SECTIONS.flatMap(([, fields]) => fields)) {
    const value = text(path);
    if (kind === 'channels') put(brief, path, data.getAll(path));
    else if (kind === 'list') put(brief, path, lines(value));
    else if (value === '') continue;
    else if (kind === 'money') put(brief, path, toCents(value));
    else if (kind === 'number') put(brief, path, Number.isFinite(Number(value)) ? Number(value) : value);
    else if (kind === 'yesno') put(brief, path, value === 'yes');
    else put(brief, path, value);
  }
  const pastPosts = text('pastPosts').split(/^[ \t]*---[ \t]*$/m).filter((post) => post.trim());
  return { name: text('name'), timezone: text('timezone'), brief, pastPosts };
}

function Choice({ name, label, options }: { name: string; label: string; options: string[] }) {
  return (
    <p>
      <label>
        {label}{' '}
        <select name={name} defaultValue="">
          <option value="">Not answered</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
    </p>
  );
}

function Input({ field: [path, label, kind = 'text'] }: { field: Field }) {
  if (kind === 'yesno') return <Choice name={path} label={label} options={['yes', 'no']} />;
  if (kind === 'outcome') return <Choice name={path} label={label} options={OUTCOMES} />;
  if (kind === 'channels') {
    return (
      <fieldset>
        <legend>{label}</legend>
        {CHANNELS.map((channel) => (
          <label key={channel}>
            <input type="checkbox" name={path} value={channel} /> {channel.replace('_', ' ')}{' '}
          </label>
        ))}
      </fieldset>
    );
  }
  return (
    <p>
      <label>
        {label}
        {kind === 'list' && ' (one per line)'}{' '}
        {kind === 'long' || kind === 'list' ? (
          <textarea name={path} rows={3} />
        ) : (
          <input name={path} type={kind === 'date' ? 'date' : 'text'} />
        )}
      </label>
    </p>
  );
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
      <Choice name="timezone" label="Timezone" options={timezones} />
      <Choice name="currency" label="Currency" options={currencies} />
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
