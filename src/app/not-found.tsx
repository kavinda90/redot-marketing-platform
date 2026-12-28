'use client';

// A client component, so that these words are sent only when this page is shown. Next puts a server one into the
// data of every page, where "does not exist" reads like a leaked database error on /health.
import Link from 'next/link';
import { Plain } from './parts';

// No menu: Shell needs a role check, which would send a signed-out person away instead of answering 404.
export default function NotFound() {
  return (
    <Plain title="Page not found">
      <p>This address does not exist, or what was here is gone.</p>
      <p>
        <Link href="/" className="button primary">
          Go to the home page
        </Link>
      </p>
    </Plain>
  );
}
