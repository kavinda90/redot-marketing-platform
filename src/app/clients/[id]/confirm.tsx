'use client';

import { useEffect, useRef, useState } from 'react';
import { Notice } from '../../parts';

const UNSENT = 'No reply came, so this brief may have been confirmed. It is safe to confirm it again.';

interface Result {
  message: string;
  /** Trying again cannot work. */
  final?: boolean;
  /** A newer version exists. */
  stale?: boolean;
}

/** The button that confirms the brief on screen, named by its id. */
export function Confirm({ id, briefId, version }: { id: string; briefId: string; version: number }) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => notice.current?.focus(), [result]);

  async function confirm() {
    setSending(true);
    setResult(null);
    try {
      const response = await fetch(`/api/clients/${id}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ briefId }),
      });
      const reply = await response.json();
      // A full load, so that the page shows the confirmed brief.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (response.ok) return window.location.assign(`/clients/${id}`);
      const stale = response.status === 409;
      // Only the reply for an incomplete brief names what is missing.
      setResult({ message: reply.message, stale, final: stale || response.status === 404 || Boolean(reply.missing) });
    } catch {
      setResult({ message: UNSENT });
    }
    setSending(false);
  }

  return (
    <>
      <p>{`This is version ${version}. Check the answers in the draft brief first. Confirming locks this version, so it can no longer be edited.`}</p>
      {result && (
        <Notice wrong ref={notice}>
          <p>
            {result.message} {result.stale && <a href={`/clients/${id}`}>See the newest version</a>}
          </p>
        </Notice>
      )}
      {!result?.final && (
        <button type="button" className="button primary" disabled={sending} onClick={confirm}>
          {sending ? 'Confirming…' : 'Confirm brief'}
        </button>
      )}
    </>
  );
}
