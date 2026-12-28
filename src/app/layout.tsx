import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import './globals.css';

// Served by the app itself. Not next/font/google, which would need Google at build time.
const inter = localFont({ src: './fonts/inter-latin-wght-normal.woff2', weight: '100 900', variable: '--font-inter' });
const poppins = localFont({ src: './fonts/poppins-latin-600-normal.woff2', weight: '600', variable: '--font-poppins' });

export const metadata = { title: 'Redot marketing platform' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${poppins.variable}`}>
      <body>{children}</body>
    </html>
  );
}
