import type { Metadata } from 'next';
import { Archivo, Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const archivo = Archivo({
  subsets: ['latin'],
  axes: ['wdth'],
  variable: '--font-archivo',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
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
    <html lang="en" className={`${inter.variable} ${archivo.variable} ${jetbrainsMono.variable} dark`}>
      <body className="min-h-screen antialiased">
        {children}
      </body>
    </html>
  );
}
