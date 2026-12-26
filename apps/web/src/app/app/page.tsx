import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { ControlPlaneApp } from '@/components/ControlPlaneApp';
import { trySyncVault } from '@/lib/server/chain-sync';
import {
  getActiveVault,
  normalizeSessionId,
  restoreVaults,
  serializeVault,
} from '@/lib/server/vault-store';
import { CONTROL_PLANE_TABS } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function ControlPlanePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const cookieStore = await cookies();
  const rawCookie = cookieStore.get('veto_session')?.value;
  const normalized = rawCookie ? normalizeSessionId(rawCookie) : 'default';
  const sessionId =
    rawCookie && normalized !== 'default' ? normalized : randomUUID();

  restoreVaults(sessionId, cookieStore.get('veto_vaults')?.value);
  const { vault, store } = getActiveVault(undefined, sessionId);
  // A returning visitor may land on a server that has never seen this vault.
  if (rawCookie) await trySyncVault(vault, 2500);
  const initialVault = serializeVault(vault, store);
  // A link such as /app?tab=x402 opens that tab.
  const { tab } = await searchParams;

  return (
    <ControlPlaneApp
      initialVault={initialVault}
      initialSessionId={sessionId}
      initialTab={CONTROL_PLANE_TABS.find((id) => id === tab)}
    />
  );
}
