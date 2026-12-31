import type { Metadata } from 'next';
import { WalletPage } from '@/components/WalletPage';

const title = 'Give your AI agent an allowance · Veto402';
const description =
  'Create a Stellar wallet with your fingerprint. Your AI agent can pay only the shops you approve, up to your limits.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    type: 'website',
    siteName: 'Veto402',
    url: '/wallet',
    title,
    description,
    // Without its own picture, a page with `openGraph` has none: Next.js does not take that of the layout.
    images: '/opengraph-image.png',
  },
  twitter: { card: 'summary_large_image', title, description },
  alternates: { canonical: '/wallet' },
  // Links from an agent carry the wallet address and the payment it asks for.
  referrer: 'no-referrer',
};

export default function Page() {
  return <WalletPage />;
}
