import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Veto402 · Enterprise Agentic Payment Firewall & Quantum Vault',
  description:
    'Give AI agents a wallet. Keep the quantum-safe veto. Stellar Protocol 28 & 30 ML-DSA, CAP-84, CAP-85, and VetoGuard-ONNX Control Plane.',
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
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable} dark`}>
      <body className="min-h-screen bg-[#09090B] text-[#FAFAFA] antialiased selection:bg-violet-500/30 selection:text-violet-100">
        {children}
      </body>
    </html>
  );
}
