import type { Metadata } from 'next';
import { Literata, Public_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { AppShell } from './app-shell';
import './globals.css';

const reading = Literata({ subsets: ['latin'], variable: '--font-reading' });
const ui = Public_Sans({ subsets: ['latin'], variable: '--font-ui' });

export const metadata: Metadata = {
  title: 'AskMyDoc',
  description: 'Ask questions about your own documents.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${reading.variable} ${ui.variable}`}>
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
