import type { Metadata } from 'next';
import { AttackPage } from '@/components/AttackPage';

const title = 'Rob this AI agent · Veto402';
const description =
  'An AI agent, its AI guard and a contract on Stellar protect a real wallet. Beat all three levels, and the money is yours.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'Veto402', url: '/attack', title, description },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <AttackPage />;
}
