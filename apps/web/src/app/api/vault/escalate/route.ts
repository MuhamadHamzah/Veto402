import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  QuantumLockdownError,
  proposeEscalation,
  resolveEscalation,
  resolveSessionIdFromRequest,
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
      action: 'propose' | 'approve' | 'reject';
      vaultId?: string;
      escalationId?: string;
      merchant?: string;
      amount?: string | number;
      reason?: string;
      webauthnAssertion?: {
        credentialId?: string;
        signatureHex?: string;
        clientDataJson?: string;
        authenticatorDataHex?: string;
      };
    };

    if (body.action === 'propose') {
      const res = proposeEscalation(
        body.vaultId,
        {
          merchant: body.merchant,
          amount: body.amount,
          reason: body.reason,
        },
        sessionId
      );
      return jsonWithCors({ ok: true, ...res });
    }

    if (body.action === 'approve' || body.action === 'reject') {
      const res = resolveEscalation(
        body.vaultId,
        {
          escalationId: body.escalationId,
          decision: body.action,
          webauthnAssertion: body.webauthnAssertion,
        },
        sessionId
      );
      return jsonWithCors({ ok: true, ...res });
    }

    return jsonWithCors(
      { error: `Unsupported escalation action: ${String(body.action)}` },
      { status: 400 }
    );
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
