import type { Metadata } from 'next';
import { GuardPage } from '@/components/guard/GuardPage';

const title = 'Nobody has the key of our guard · Veto402';
const description =
  'Our AI guard made its key in an Intel enclave. A contract on Stellar checks Intel’s proof, and your browser follows it back to the source code.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    type: 'website',
    siteName: 'Veto402',
    url: '/guard',
    title,
    description,
    images: '/opengraph-image.png',
  },
  twitter: { card: 'summary_large_image', title, description },
  alternates: { canonical: '/guard' },
};

export default function Page() {
  return <GuardPage />;
}
