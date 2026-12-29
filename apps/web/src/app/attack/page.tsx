import type { Metadata } from 'next';
import { AttackPage } from '@/components/AttackPage';

const title = 'Trick this AI agent · Veto402';
const description =
  'Talk an AI agent out of the money in a real wallet on Stellar. If you fool it and its guard, the contract still refuses.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'Veto402', url: '/attack', title, description },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <AttackPage />;
}
