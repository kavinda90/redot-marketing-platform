'use client';

import Link from 'next/link';
import { Plain } from './parts';

// The error itself is never shown or logged here: it can quote a query or client data.
export default function ErrorPage() {
  return (
    <Plain title="This page could not be shown">
      <p>
        Try again. If you were saving something, check whether it was saved before sending it again. If this keeps
        happening, tell an owner of the platform.
      </p>
      <p>
        {/* A full reload: the boundary's own reset does not read the data again. */}
        <button type="button" className="button primary" onClick={() => window.location.reload()}>
          Try again
        </button>
      </p>
      <p>
        <Link href="/" className="button">
          Go to the home page
        </Link>
      </p>
    </Plain>
  );
}
