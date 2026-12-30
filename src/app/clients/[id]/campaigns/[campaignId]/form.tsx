'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { Decision } from '../../../../../policy/plan-decision';

const UNSAVED = 'This decision may not have been saved. It is safe to send it again.';
const STALE = 'This plan has already been decided or has changed. Nothing was saved. Reload the page.';

interface Failure {
  decision: Decision;
  message: string;
  note?: boolean;
  stale?: boolean;
}

interface Props {
  clientId: string;
  campaignId: string;
  planId: string;
  damaged: boolean;
}

export function DecisionForm({ clientId, campaignId, planId, damaged }: Props) {
  const [note, setNote] = useState('');
  const [sending, setSending] = useState<Decision | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  async function send(decision: Decision) {
    setSending(decision);
    setFailure(null);
    try {
      const response = await fetch(`/api/clients/${clientId}/plans/${planId}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(note ? { decision, note } : { decision }),
      });
      // A full load, so that the page shows what is now saved.
      if (response.ok) return window.location.reload();
      const reply: { message?: string; fields?: { note?: string } } = await response.json();
      if (response.status === 409) setFailure({ decision, message: STALE, stale: true });
      else if (reply.fields?.note) setFailure({ decision, message: reply.fields.note, note: true });
      else setFailure({ decision, message: response.status === 503 ? UNSAVED : (reply.message ?? UNSAVED) });
    } catch {
      setFailure({ decision, message: UNSAVED });
    }
    setSending(null);
  }

  const button = (decision: Decision, label: string, primary?: boolean) => (
    <button
      type="button"
      className={primary ? 'button primary' : undefined}
      disabled={sending !== null}
      aria-busy={sending === decision || undefined}
      onClick={() => send(decision)}
    >
      {sending === decision ? 'Saving…' : label}
    </button>
  );
  /** The message about the whole decision, above the buttons it is about. */
  const wrong = (approving: boolean) =>
    failure && !failure.note && (failure.decision === 'approve') === approving && (
      <div role="alert" className="wrong">
        <p>{failure.message}</p>
        {failure.stale && (
          // A new tab, so that what was typed stays here.
          <p>
            <Link href={`/clients/${clientId}/campaigns/${campaignId}`} target="_blank">
              See the newest version
            </Link>
          </p>
        )}
      </div>
    );

  return (
    <div className="decide">
      {damaged ? (
        <p>It cannot be approved. Send it back or reject it.</p>
      ) : (
        <>
          {wrong(true)}
          {button('approve', 'Approve plan', true)}
          <p className="small">Starts the campaign. Nothing is published or spent until its own approval.</p>
        </>
      )}
      <div className="field">
        <label htmlFor="note">Note</label>
        <textarea
          id="note"
          rows={5}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          aria-invalid={failure?.note ? true : undefined}
          aria-describedby="note-help"
        />
        <p id="note-help" className="small">
          Needed to send the plan back. The AI reads it when it plans again, so leave out personal details.
        </p>
        {failure?.note && (
          <p role="alert" className="wrong">
            {failure.message}
          </p>
        )}
      </div>
      {wrong(false)}
      {button('send_back', 'Send back with this note')}
      {button('reject', 'Reject and end this campaign')}
      <p className="small">This cannot be undone here.</p>
    </div>
  );
}
