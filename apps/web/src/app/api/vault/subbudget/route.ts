import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  QuantumLockdownError,
  resolveSessionIdFromRequest,
  runSubBudgetAction,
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
    if (err instanceof QuantumLockdownError) {
      return jsonWithCors(
        {
          ok: false,
          errorCode: err.errorCode,
          error: err.message,
          errorReason: err.message,
        },
        { status: 403 }
      );
    }
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
