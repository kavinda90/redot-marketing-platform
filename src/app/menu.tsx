'use client';

import { useState, type ReactNode } from 'react';

/** The dark menu. On a narrow screen it is a top bar, and CSS hides its links until the button opens them. */
export function Menu({ logo, children }: { logo: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <header className="side">
      {logo}
      <button type="button" className="menu-button" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}>
        Menu
      </button>
      <nav id="menu" className="menu">
        {children}
      </nav>
    </header>
  );
}
