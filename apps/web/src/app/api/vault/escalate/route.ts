import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  describeActionError,
  escalationChallenge,
  proposeOnTestnet,
  resolveOnTestnet,
} from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import {
  proposeEscalation,
  resolveEscalation,
  resolveSessionIdFromRequest,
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
      action: 'propose' | 'challenge' | 'approve' | 'reject';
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

    if (liveTestnetEnabled()) {
      switch (body.action) {
        case 'propose':
          return jsonWithCors({ ok: true, ...(await proposeOnTestnet(body.vaultId, body, sessionId)) });
        case 'challenge':
          return jsonWithCors(
            await escalationChallenge(body.vaultId, body.escalationId, sessionId)
          );
        case 'approve':
        case 'reject':
          return jsonWithCors({
            ok: true,
            ...(await resolveOnTestnet(
              body.vaultId,
              { ...body, decision: body.action },
              sessionId
            )),
          });
      }
    }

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
    const { status, body } = describeActionError(err);
    return jsonWithCors(body, { status });
  }
}
