// Small parts that screens share. Buttons and fields are plain styles in globals.css.
import type { ReactNode } from 'react';

/** A card. `todo` turns it pink, only while there is something to do. */
export function Panel({ title, todo, children }: { title: string; todo?: boolean; children: ReactNode }) {
  return (
    <section className={todo ? 'panel todo' : 'panel'}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function Progress({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <div>
      <p>
        {value} of {max} answered
      </p>
      <progress aria-label={label} value={value} max={max} />
    </div>
  );
}
