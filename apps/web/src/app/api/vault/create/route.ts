import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { createVault, resolveSessionIdFromRequest } from '@/lib/server/vault-store';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      perTxCap?: string | number;
      dailyCap?: string | number;
      cooldownLedgers?: number;
      minLedgerCooldown?: number;
      minSecCooldown?: number;
      allowlist?: string[] | string;
      passkeyPkHex?: string;
      passkeyCredentialId?: string;
      deployOnTestnet?: boolean;
    };

    const sessionId = resolveSessionIdFromRequest(req);
    const state = await createVault(body, sessionId);
    return jsonWithCors(state, { status: 201 });
  } catch (err) {
    return jsonWithCors(
      {
        error: err instanceof Error ? err.message : String(err),
        errorReason: err instanceof Error ? err.message : String(err),
      },
      { status: 400 }
    );
  }
}
