// The planning button, with what it costs. A plain form, so the browser shows its own loading sign.
import { randomUUID } from 'node:crypto';

export function StartPlanning({ action, label, version }: { action: string; label: string; version?: number }) {
  return (
    <>
      <p>Planning takes several minutes and uses the client&apos;s monthly AI budget.</p>
      <form method="post" action={action}>
        {/* New on each page load, so that one loaded page starts one job at most. */}
        <input type="hidden" name="request" value={randomUUID()} />
        {version !== undefined && <input type="hidden" name="version" value={version} />}
        <button type="submit" className="button primary">
          {label}
        </button>
      </form>
    </>
  );
}
