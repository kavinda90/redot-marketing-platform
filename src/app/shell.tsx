import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Person } from '../auth/session';
import { Menu } from './menu';

interface Props {
  /** The person the page's own role check returned, so that the menu never shows an old role. */
  person: Person;
  current: '/' | '/clients' | '/staff';
  children: ReactNode;
}

export function Shell({ person, current, children }: Props) {
  // No prefetching: those requests run beside whatever the person presses first on the page.
  const link = (href: Props['current']) => ({ href, prefetch: false, 'aria-current': href === current ? ('page' as const) : undefined });
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Menu
        logo={
          <Link {...link('/')} className="logo">
            <Image src="/redot-logo-white.png" alt="Redot home" width={120} height={48} loading="eager" unoptimized />
          </Link>
        }
      >
        <Link {...link('/clients')}>Clients</Link>
        {person.role === 'owner' && <Link {...link('/staff')}>Staff</Link>}
        <div className="who">
          <p>{person.name}</p>
          <p className="small">{person.role}</p>
          <form method="post" action="/auth/sign-out">
            <button type="submit">Sign out</button>
          </form>
        </div>
      </Menu>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
