import type { Metadata } from 'next';
import localFont from 'next/font/local';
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
  'Let AI agents pay on Stellar without handing them the whole wallet. An AI guard checks every payment and the vault contract enforces your limits.';

export const metadata: Metadata = {
  metadataBase: new URL('https://www.veto402.tech'),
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
