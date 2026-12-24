import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { ControlPlaneApp } from '@/components/ControlPlaneApp';
import {
  getActiveVault,
  normalizeSessionId,
  serializeVault,
} from '@/lib/server/vault-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function ControlPlanePage() {
  const cookieStore = await cookies();
  const rawCookie = cookieStore.get('veto_session')?.value;
  const normalized = rawCookie ? normalizeSessionId(rawCookie) : 'default';
  const sessionId =
    rawCookie && normalized !== 'default' ? normalized : randomUUID();

  const { vault, store } = getActiveVault(undefined, sessionId);
  const initialVault = serializeVault(vault, store);

  return (
    <ControlPlaneApp initialVault={initialVault} initialSessionId={sessionId} />
  );
}
