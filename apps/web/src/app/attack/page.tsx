import type { Metadata } from 'next';
import { AttackPage } from '@/components/AttackPage';

const title = 'One attack, two wallets · Veto402';
const description =
  'Trick an AI agent into stealing from two real wallets on Stellar Testnet. Only the one without Veto402 loses its money.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'Veto402', url: '/attack', title, description },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <AttackPage />;
}
