import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  getActiveVault,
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
  const vaultId = req.nextUrl.searchParams.get('vaultId');
  const sessionId = resolveSessionIdFromRequest(req);
  const { vault, store } = getActiveVault(vaultId, sessionId);
  return jsonWithCors(serializeVault(vault, store), { status: 200 });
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
    const state = selectActiveVault(body.activeVaultId, sessionId);
    return jsonWithCors(state, { status: 200 });
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
