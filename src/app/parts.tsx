// Small parts that screens share. Buttons and fields are plain styles in globals.css.
import Image from 'next/image';
import type { ReactNode, Ref } from 'react';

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

/** A message about the whole page or form. With a `ref` it can be given the focus. */
export function Notice({ wrong, ref, children }: { wrong?: boolean; ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div role="alert" className={wrong ? 'notice wrong' : 'notice'} ref={ref} tabIndex={ref ? -1 : undefined}>
      {children}
    </div>
  );
}

/** A page without a menu: the logo, then one centred column. */
export function Plain({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="plain">
      <Image src="/redot-logo.png" alt="Redot" width={120} height={48} loading="eager" unoptimized />
      <h1>{title}</h1>
      {children}
    </main>
  );
}
