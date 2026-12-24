import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  resolveSessionIdFromRequest,
  triggerKillSwitch,
} from '@/lib/server/vault-store';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function POST(req: NextRequest) {
  try {
    const sessionId = resolveSessionIdFromRequest(req);
    const body = (await req.json().catch(() => ({}))) as {
      vaultId?: string;
      sweepTo?: string;
    };
    const res = triggerKillSwitch(
      body.vaultId,
      { sweepTo: body.sweepTo },
      sessionId
    );
    return jsonWithCors({ ok: true, ...res });
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
