import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  resolveSessionIdFromRequest,
  runFleetAction,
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
    const body = (await req.json()) as {
      action: 'deploy' | 'upgrade';
      vaultId?: string;
      tag?: string;
      wasmHash?: string;
    };

    if (body.action !== 'deploy' && body.action !== 'upgrade') {
      return jsonWithCors(
        { error: `Unsupported fleet action: ${String(body.action)}` },
        { status: 400 }
      );
    }

    const res = runFleetAction(
      body.vaultId,
      {
        action: body.action,
        tag: body.tag,
        wasmHash: body.wasmHash,
      },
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
