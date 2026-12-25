import type { Metadata } from 'next';
import { OwnerApp } from '@/components/OwnerApp';

export const metadata: Metadata = {
  title: 'Owner · Veto402',
  description:
    'Create the key that controls your agent’s vault, approve merchants, set limits and freeze it. The key stays in your browser.',
  // Links from an agent carry the vault address and the payment it asks for.
  referrer: 'no-referrer',
  robots: { index: false },
};

export default function OwnerPage() {
  return <OwnerApp />;
}
