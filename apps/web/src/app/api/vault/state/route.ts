import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { trySyncVault } from '@/lib/server/chain-sync';
import {
  getActiveVault,
  rememberVaults,
  resolveSessionIdFromRequest,
  selectActiveVault,
  serializeVault,
} from '@/lib/server/vault-store';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET(req: NextRequest) {
  try {
    const vaultId = req.nextUrl.searchParams.get('vaultId');
    const sessionId = resolveSessionIdFromRequest(req);
    const { vault, store } = getActiveVault(vaultId, sessionId);
    await trySyncVault(vault);
    return jsonWithCors(serializeVault(vault, store), { status: 200 });
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 404 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { activeVaultId?: string };
    if (!body.activeVaultId) {
      return jsonWithCors(
        { error: 'activeVaultId is required' },
        { status: 400 }
      );
    }
    const sessionId = resolveSessionIdFromRequest(req);
    await trySyncVault(getActiveVault(body.activeVaultId, sessionId).vault);
    const state = selectActiveVault(body.activeVaultId, sessionId);
    return rememberVaults(req, jsonWithCors(state, { status: 200 }), sessionId);
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
