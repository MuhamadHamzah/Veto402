import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { SITE } from '@/lib/links';
import './globals.css';

// The files are in the repository, so that the site can be built without access to Google Fonts.
const inter = localFont({
  src: './fonts/inter.woff2',
  weight: '100 900',
  variable: '--font-inter',
});

const archivo = localFont({
  src: './fonts/archivo.woff2',
  weight: '100 900',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
  variable: '--font-archivo',
});

const jetbrainsMono = localFont({
  src: './fonts/jetbrains-mono.woff2',
  weight: '100 800',
  variable: '--font-jetbrains-mono',
});

const title = 'Veto402 · Payment firewall for AI agents on Stellar';
const description =
  'Write in one sentence what your AI agent may buy. An AI guard signs only the payments that fit, and a contract on Stellar refuses all others.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title,
  description,
  openGraph: { type: 'website', siteName: 'Veto402', url: '/', title, description },
  twitter: { card: 'summary_large_image', title, description },
  icons: {
    icon: '/logo-veto-clean.png',
    apple: '/logo-veto-clean.png',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${archivo.variable} ${jetbrainsMono.variable} dark`}
      data-scroll-behavior="smooth" // Next.js then opens another page at its top at once
    >
      <body className="min-h-screen antialiased">
        {children}
      </body>
    </html>
  );
}
