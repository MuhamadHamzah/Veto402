import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  describeActionError,
  subBudgetOnTestnet,
} from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import {
  resolveSessionIdFromRequest,
  runSubBudgetAction,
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
      action: 'create' | 'deposit' | 'spend';
      vaultId?: string;
      subId: string;
      amount?: string;
    };

    if (
      body.action !== 'create' &&
      body.action !== 'deposit' &&
      body.action !== 'spend'
    ) {
      return jsonWithCors(
        { error: `Unsupported subbudget action: ${String(body.action)}` },
        { status: 400 }
      );
    }

    if (liveTestnetEnabled()) {
      const live = await subBudgetOnTestnet(body.vaultId, body, sessionId, req.nextUrl.origin);
      return jsonWithCors({ ok: true, ...live });
    }

    const res = runSubBudgetAction(
      body.vaultId,
      {
        action: body.action,
        subId: body.subId,
        amount: body.amount,
      },
      sessionId
    );
    return jsonWithCors({ ok: true, ...res });
  } catch (err) {
    const { status, body } = describeActionError(err);
    return jsonWithCors(body, { status });
  }
}
