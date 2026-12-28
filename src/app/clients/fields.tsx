'use client';

// The questions of the brief: their labels, their inputs and how a filled-in form is read.
import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import { fromCents, toCents } from '../../clients/money';
import { Notice } from '../parts';

type Kind = 'text' | 'url' | 'long' | 'list' | 'number' | 'money' | 'date' | 'yesno' | 'channels' | 'outcome';
export type Field = [path: string, label: string, kind?: Kind];
export type Section = [title: string, fields: Field[]];
type Brief = Record<string, unknown>;

const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

const audience = (index: number): Field[] => {
  const prefix = index ? `Audience ${index + 1}: ` : '';
  return [
    [`audience.${index}.who`, index ? `${prefix}who they are` : 'Who they are', 'long'],
    [`audience.${index}.problem`, index ? `${prefix}their problem` : 'Their problem', 'long'],
  ];
};

const offer = (index: number): Field[] => [
  [`offers.${index}.name`, `Offer ${index + 1}: name`],
  [`offers.${index}.details`, `Offer ${index + 1}: details`, 'long'],
  [`offers.${index}.valid_until`, `Offer ${index + 1}: valid until`, 'date'],
];

// Paths are those of the brief schema.
export const sections = (audiences = 1, offers = 3): Section[] => [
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
  ['Audience', numbers(audiences).flatMap(audience)],
  ['Offers', numbers(offers).flatMap(offer)],
  ['Budget', [['budget.monthly_ads_cents', 'Monthly ad budget', 'money']]],
  ['Brand', [
    ['brand.voice', 'Voice', 'long'],
    ['brand.avoid', 'Things to avoid', 'list'],
    ['brand.languages', 'Languages', 'list'],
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

/** The answers of the brief schema that the form does not ask for. */
function otherLabels(path: string) {
  const group = /^audience\.(\d+)\./.exec(path);
  const prefix = Number(group?.[1]) ? `Audience ${Number(group![1]) + 1}: ` : '';
  const labels: Record<string, string> = {
    'business.website': 'Website',
    'business.competitors': 'Competitors',
    'budget.currency': 'Currency',
    objections: 'Their objections',
    questions_they_ask: 'Questions they ask',
    'brand.examples_they_like': 'Examples they like',
    'measurement.notes': 'Tracking notes',
    'capacity.client_can_supply': 'What the client can supply',
  };
  const label = labels[group ? path.slice(group[0].length) : path];
  return label && prefix ? prefix + label.toLowerCase() : label;
}

/** The name of one question in plain words. A component, so that a server page can use it. */
export function Question({ path }: { path: string }) {
  const count = Number(/\.(\d+)\./.exec(path)?.[1] ?? 0) + 1;
  return otherLabels(path) ?? labelFor(`brief.${path}`, sections(count, count));
}

const CHANNELS = ['facebook', 'instagram', 'blog', 'email', 'meta_ads'];
const OUTCOMES = ['leads', 'sales', 'bookings', 'awareness', 'retention'];

/** The label of the answer a server message is about. */
export function labelFor(path: string, shown: Section[] = sections()) {
  const labels: Record<string, string> = Object.fromEntries([
    ['name', 'Client name'],
    ['timezone', 'Timezone'],
    ['pastPosts', 'Past posts'],
    ['brief.business.website', 'Website'],
    ['brief.budget.currency', 'Currency'],
    ...shown.flatMap(([, fields]) => fields.map(([field, label]) => [`brief.${field}`, label])),
  ]);
  // A message about one item of a list is shown under the list's label.
  return labels[path] ?? labels[path.replace(/\.\d+$/, '')] ?? path;
}

const lines = (text: string) => text.split('\n').filter((line) => line.trim());

/** Puts an answer at its path. An unanswered question is left out, or removed. */
function put(brief: Brief, path: string, value: unknown) {
  const keys = path.split('.');
  const none = value === '' || value === undefined || (Array.isArray(value) && value.length === 0);
  let at = brief;
  for (const [index, key] of keys.slice(0, -1).entries()) {
    if (none && at[key] === undefined) return;
    at = (at[key] ??= /^\d+$/.test(keys[index + 1]!) ? [] : {}) as Brief;
  }
  if (none) delete at[keys.at(-1)!];
  else at[keys.at(-1)!] = value;
}

function answer(data: FormData, path: string, kind: Kind = 'text'): unknown {
  if (kind === 'channels') return data.getAll(path);
  const value = String(data.get(path) ?? '').trim();
  if (kind === 'list') return lines(value);
  if (value === '') return value;
  if (kind === 'money') return toCents(value);
  if (kind === 'number') return Number.isFinite(Number(value)) ? Number(value) : value;
  return kind === 'yesno' ? value === 'yes' : value;
}

/** What a form held before anything was typed or pressed, as the browser holds it. */
export function startOf(form: HTMLFormElement) {
  const copy = form.cloneNode(true) as HTMLFormElement;
  copy.reset();
  return new FormData(copy);
}

export const noneName = (path: string) => `none:${path}`;

/**
 * Reads the answers into a brief. With `start` it edits `brief`: a field nobody touched keeps the saved value,
 * which splitting and joining text could change.
 */
export function readAnswers(data: FormData, shown: Section[], brief: Brief = {}, start?: FormData) {
  for (const [path, , kind] of shown.flatMap(([, fields]) => fields)) {
    const none = data.has(noneName(path));
    const touched = [path, noneName(path)].some((name) => !start || String(data.getAll(name)) !== String(start.getAll(name)));
    if (!touched) continue;
    put(brief, path, answer(data, path, kind));
    if (none) {
      const [section, key] = path.split('.') as [string, string];
      brief[section] = { ...(brief[section] as Brief | undefined), [key]: [] };
    }
  }
  return brief;
}

const HELP: Partial<Record<Kind, string>> = {
  list: 'One per line.',
  money: "In the client's currency, such as 1500 or 1,500.50.",
  url: 'Start with http:// or https://.',
};

/** What an input says about its help and its error. Its id is what a summary line links to. */
function described(name: string, help?: string, error?: string) {
  const ids = [help && `help-${name}`, error && `error-${name}`].filter(Boolean).join(' ');
  return { id: `field-${name}`, 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}

/** What goes under an input: its help, then its error. */
function Notes({ name, help, error }: { name: string; help?: string; error?: string }) {
  return (
    <>
      {help && (
        <p id={`help-${name}`} className="small">
          {help}
        </p>
      )}
      {error && (
        <p id={`error-${name}`} className="wrong">
          {error}
        </p>
      )}
    </>
  );
}

interface ChoiceProps {
  name: string;
  label: string;
  options: string[];
  value?: string;
  error?: string;
  children?: ReactNode;
}

export function Choice({ name, label, options, value = '', error, children }: ChoiceProps) {
  return (
    <div className="field">
      <label>
        {label}
        <select name={name} defaultValue={value} {...described(name, undefined, error)}>
          <option value="">Not answered</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <Notes name={name} error={error} />
      {children}
    </div>
  );
}

function startingText(value: unknown, kind: Kind) {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.join('\n');
  if (kind === 'yesno') return value ? 'yes' : 'no';
  return kind === 'money' && typeof value === 'number' ? fromCents(value) : String(value);
}

interface InputProps {
  field: Field;
  /** The saved answer. */
  value?: unknown;
  error?: string;
  required?: boolean;
  /** Goes under the input: notes about this one question. */
  children?: ReactNode;
}

export function Input({ field: [path, label, kind = 'text'], value, error, required, children }: InputProps) {
  const text = startingText(value, kind);
  if (kind === 'channels') {
    const { id, ...state } = described(path, undefined, error);
    return (
      <fieldset className="field" aria-describedby={state['aria-describedby']}>
        <legend>{label}</legend>
        {CHANNELS.map((channel, index) => (
          <label key={channel} className="tick">
            <input
              type="checkbox"
              name={path}
              value={channel}
              defaultChecked={Array.isArray(value) && value.includes(channel)}
              id={index ? undefined : id}
              {...state}
            />
            {channel.replace('_', ' ')}
          </label>
        ))}
        <Notes name={path} error={error} />
        {children}
      </fieldset>
    );
  }
  if (kind === 'yesno' || kind === 'outcome') {
    return (
      <Choice name={path} label={label} options={kind === 'yesno' ? ['yes', 'no'] : OUTCOMES} value={text} error={error}>
        {children}
      </Choice>
    );
  }
  const help = HELP[kind];
  const state = described(path, help, error);
  return (
    <div className="field">
      <label>
        {label}
        {kind === 'long' || kind === 'list' ? (
          <textarea name={path} rows={3} defaultValue={text} {...state} />
        ) : (
          <input
            name={path}
            type={kind === 'date' ? 'date' : 'text'}
            inputMode={kind === 'number' || kind === 'money' ? 'decimal' : kind === 'url' ? 'url' : undefined}
            defaultValue={text}
            required={required}
            {...state}
          />
        )}
      </label>
      <Notes name={path} help={help} error={error} />
      {children}
    </div>
  );
}

/** Past posts, in one box. Only the new client form has it. */
export function PastPosts({ error }: { error?: string }) {
  const help = 'Put a line holding only --- between posts.';
  return (
    <div className="field">
      <label>
        Past posts
        <textarea name="pastPosts" rows={8} {...described('pastPosts', help, error)} />
      </label>
      <Notes name="pastPosts" help={help} error={error} />
    </div>
  );
}

const sectionId = (title: string) => `section-${title.toLowerCase().replaceAll(' ', '-')}`;

export function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section id={sectionId(title)} className="form-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** `note` is a few words about a section, shown beside its link. */
export function SectionLinks({ titles, note }: { titles: string[]; note?: (title: string) => string }) {
  return (
    <nav aria-label="Sections of this form">
      <ul className="sections">
        {titles.map((title) => (
          <li key={title}>
            <a href={`#${sectionId(title)}`}>{title}</a>
            {note && <span className="small">{note(title)}</span>}
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface Reply {
  message: string;
  /** Messages by the server's path of the answer. */
  fields?: Record<string, string>;
}

/** The server's path of each brief answer on a form, and the name of its input. */
export const briefNames = (shown: Section[]) =>
  shown.flatMap(([, fields]) => fields.map(([path]): [string, string] => [`brief.${path}`, path]));

/** The input a message belongs to. A message about one item of a list belongs to the list's input. */
const inputFor = (onForm: Map<string, string>, path: string) => onForm.get(path) ?? onForm.get(path.replace(/\.\d+$/, ''));

/** What each input has wrong with it, by name. */
export function errorsByName(onForm: Map<string, string>, reply: Reply | null) {
  const found: Partial<Record<string, string>> = {};
  for (const [path, message] of Object.entries(reply?.fields ?? {})) {
    const name = inputFor(onForm, path);
    if (name) found[name] = found[name] ? `${found[name]} ${message}` : message;
  }
  return found;
}

interface SummaryProps {
  reply: Reply;
  onForm: Map<string, string>;
  shown: Section[];
  /** A notice that nothing is wrong. */
  neutral?: boolean;
  /** A link after the message. */
  children?: ReactNode;
}

/** Why the form was not saved, above the save button. It takes the focus each time there is a new reply. */
export function Summary({ reply, onForm, shown, neutral, children }: SummaryProps) {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => notice.current?.focus(), [reply]);
  return (
    <Notice wrong={!neutral} ref={notice}>
      <p>
        {reply.message} {children}
      </p>
      <ul>
        {Object.entries(reply.fields ?? {}).map(([path, message]) => {
          const name = inputFor(onForm, path);
          const line = `${labelFor(path, shown)}: ${message}`;
          return (
            <li key={path}>
              {name ? (
                <Link
                  href={`#field-${name}`}
                  onClick={(event) => {
                    event.preventDefault();
                    document.getElementById(`field-${name}`)?.focus();
                  }}
                >
                  {line}
                </Link>
              ) : (
                line
              )}
            </li>
          );
        })}
      </ul>
    </Notice>
  );
}

/** A website suggestion beside its field. Nothing is filled in until the button is pressed. */
export function Suggested({ label, value, quote, onUse }: { label: string; value: string | string[]; quote: string; onUse: (control: HTMLInputElement) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="suggested">
      Website suggests: {Array.isArray(value) ? value.join(', ') : value}. Quote: <q>{quote}</q>{' '}
      <button
        type="button"
        ref={button}
        aria-label={`Use this for ${label}`}
        onClick={() => onUse(button.current!.closest('.field')!.querySelector<HTMLInputElement>('input, textarea, select')!)}
      >
        Use this
      </button>
    </div>
  );
}
