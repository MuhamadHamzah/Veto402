import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  describeActionError,
  fleetOnTestnet,
} from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import {
  resolveSessionIdFromRequest,
  runFleetAction,
} from '@/lib/server/vault-store';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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

    if (liveTestnetEnabled()) {
      return jsonWithCors({ ok: true, ...(await fleetOnTestnet(body.vaultId, body, sessionId)) });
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
    const { status, body } = describeActionError(err);
    return jsonWithCors(body, { status });
  }
}
