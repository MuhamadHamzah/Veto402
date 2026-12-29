import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { GateStage } from '@/components/GateStage';
import { Header } from '@/components/Header';
import { PREVIEW, SITE } from '@/lib/links';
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

const title = 'Veto402 documentation';
const description =
  'Give an AI agent on Stellar money for what you wrote down, and nothing else. Guides, reference and proofs of the Veto402 payment firewall.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: title, template: '%s · Veto402 docs' },
  description,
  openGraph: { type: 'website', siteName: 'Veto402 docs', title, description, images: PREVIEW },
  twitter: { card: 'summary_large_image' },
  icons: { icon: '/logo-veto-clean.png', apple: '/logo-veto-clean.png' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${archivo.variable} ${jetbrainsMono.variable}`}
      data-scroll-behavior="smooth" // Next.js then opens another page at its top at once
    >
      <body className="relative min-h-screen">
        <a
          href="#content"
          className="fixed left-4 top-3 z-50 -translate-y-20 rounded bg-silver px-4 py-2 font-semibold text-black focus:translate-y-0"
        >
          Skip to the content
        </a>
        <GateStage />
        <Header />
        {children}
      </body>
    </html>
  );
}
