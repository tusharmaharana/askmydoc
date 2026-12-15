import type { Metadata } from 'next';
import { Public_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { AppShell } from './app-shell';
import './globals.css';

const ui = Public_Sans({ subsets: ['latin'], variable: '--font-ui' });

export const metadata: Metadata = {
  title: 'AskMyDoc',
  description: 'Ask questions about your own documents.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={ui.variable}>
      <body className="min-h-screen bg-paper text-ink antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
