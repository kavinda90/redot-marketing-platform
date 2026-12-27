'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import { MAY_BE_NONE } from '../../../../clients/answers';
import { Input, Suggested, labelFor, noneName, readAnswers, sections, startOf, type Field } from '../../fields';

type Brief = Record<string, unknown>;
interface Props {
  id: string;
  version: number;
  /** The saved answers, without their sources. */
  brief: Brief;
  missing: string[];
  suggestions: { field: string; value: string | string[]; quote: string }[];
}

interface Result {
  message: string;
  fields?: Record<string, string>;
  stale?: boolean;
}

const UNSENT = 'No reply came, so this may not have been saved. It is safe to send it again.';
const WEBSITE: Field = ['business.website', 'Website'];

const at = (brief: Brief, path: string) => path.split('.').reduce<unknown>((found, key) => (found as Brief | undefined)?.[key], brief);
const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);

export function EditForm({ id, version, brief, missing, suggestions }: Props) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  // A used suggestion, by path: what the control then held, which can differ from the suggestion in line breaks.
  const used = useRef(new Map<string, { held: string; value: string | string[] }>());
  const [first, ...others] = sections(Math.max(1, count(brief.audience)), Math.max(3, count(brief.offers)));
  const shown: typeof others = [[first![0], [WEBSITE, ...first![1]]], ...others];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const clash = MAY_BE_NONE.find((path) => data.has(noneName(path)) && String(data.get(path)).trim());
    if (clash) {
      setResult({ message: `${labelFor(`brief.${clash}`, shown)}: remove the text or untick None. Nothing was sent.` });
      return;
    }
    const edited = readAnswers(data, shown, structuredClone(brief), startOf(form));
    for (const [path, { held, value }] of used.current) {
      const [keys, last] = [path.split('.').slice(0, -1).join('.'), path.split('.').at(-1)!];
      if (data.get(path) === held) (at(edited, keys) as Brief)[last] = value;
    }
    setSending(true);
    setResult(null);
    try {
      const response = await fetch(`/api/clients/${id}/brief`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version, brief: edited }),
      });
      const reply = await response.json();
      // A full load, so that the client page and a later edit start from the new version.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (response.ok) return window.location.assign(`/clients/${id}`);
      setResult({ ...reply, stale: response.status === 409 });
    } catch {
      setResult({ message: UNSENT });
    }
    setSending(false);
  }

  function use(path: string, value: string | string[], control: HTMLInputElement) {
    control.value = Array.isArray(value) ? value.join('\n') : value;
    used.current.set(path, { held: control.value, value });
  }

  return (
    // "post", so that answers never reach the address bar if the script has not loaded.
    <form method="post" onSubmit={submit}>
      <p>Do not paste passwords or customers&apos; personal details.</p>
      {shown.map(([title, fields]) => (
        <section key={title}>
          <h2>{title}</h2>
          {fields.map((field) => {
            const [path] = field;
            const value = at(brief, path);
            const suggestion = suggestions.find((s) => s.field === path);
            return (
              <Input key={path} field={field} value={value}>
                {missing.includes(path) && <strong>Missing required answer</strong>}
                {MAY_BE_NONE.includes(path) && (
                  <label>
                    {' '}
                    <input type="checkbox" name={noneName(path)} defaultChecked={Array.isArray(value) && value.length === 0} /> None
                  </label>
                )}
                {suggestion && (
                  <Suggested {...suggestion} onUse={(control) => use(path, suggestion.value, control)} />
                )}
              </Input>
            );
          })}
        </section>
      ))}
      {result && (
        <div role="alert">
          <p>
            {result.message}{' '}
            {result.stale && (
              // A new tab, so that what was typed stays here.
              <Link href={`/clients/${id}`} target="_blank">
                See the newest version
              </Link>
            )}
          </p>
          <ul>
            {Object.entries(result.fields ?? {}).map(([path, message]) => (
              <li key={path}>
                {labelFor(path, shown)}: {message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <button type="submit" disabled={sending}>
        Save brief
      </button>
    </form>
  );
}
