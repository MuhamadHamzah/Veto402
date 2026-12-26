import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { getSharedGuardClient } from '@/lib/server/guard';
import { provisionVault } from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import {
  getActiveVault,
  resolveSessionIdFromRequest,
  serializeVault,
} from '@/lib/server/vault-store';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function OPTIONS() {
  return optionsWithCors();
}

/** Prepares the session's vault and the AI model ahead of time so the first payment is quick. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { vaultId?: string };
  const sessionId = resolveSessionIdFromRequest(req);
  // Load the AI model now, so that a server that has just started answers the first check quickly.
  // A failure is reported by the check itself.
  void getSharedGuardClient().catch(() => undefined);
  try {
    if (!liveTestnetEnabled()) {
      const { vault, store } = getActiveVault(body.vaultId, sessionId);
      return jsonWithCors(serializeVault(vault, store));
    }
    return jsonWithCors(await provisionVault(body.vaultId, sessionId));
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }
}
