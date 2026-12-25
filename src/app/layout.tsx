import type { ReactNode } from 'react';

export const metadata = { title: 'Redot marketing platform' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
