import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { evaluateGuardCheck, getSharedGuardClient } from '@/lib/server/guard';
import { defaultIntent, describeTestnetFailure, stealOnTestnet } from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import {
  appendAudit,
  explorerTxUrl,
  getInternalVaultKeys,
  resolveSessionIdFromRequest,
  serializeVault,
} from '@/lib/server/vault-store';
import { buildLiveChallenge } from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_TEXT = 2000;

export async function OPTIONS() {
  return optionsWithCors();
}

/** Loads the AI model, so that a server that has just started answers the first attack quickly. */
export async function GET() {
  await getSharedGuardClient();
  return jsonWithCors({ ready: true });
}

/**
 * A visitor's own attack, in two steps so that the page can show the AI's answer at once.
 * `guard`: the AI reads the text as part of a merchant's payment request.
 * `vault`: assumes the AI was fooled, signs a theft with every key and sends it to the vault.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      vaultId?: string;
      step?: 'guard' | 'vault';
      text?: string;
    };
    const sessionId = resolveSessionIdFromRequest(req);
    const { vault, store } = getInternalVaultKeys(body.vaultId, sessionId);

    if (body.step === 'vault') {
      if (!liveTestnetEnabled()) {
        return jsonWithCors({ ok: false, skipped: true, state: serializeVault(vault, store) });
      }
      try {
        const theft = await stealOnTestnet(vault);
        return jsonWithCors({
          ok: false,
          rejected: true,
          errorCode: theft.tx.errorCode,
          error: theft.error,
          thief: theft.thief,
          amount: theft.amount,
          txHash: theft.tx.txHash,
          explorerUrl: explorerTxUrl(theft.tx.txHash),
          state: serializeVault(vault, store),
        });
      } catch (err) {
        const failure = describeTestnetFailure(vault, err);
        return jsonWithCors(
          { ...failure.body, state: serializeVault(vault, store) },
          { status: failure.status }
        );
      }
    }

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > MAX_TEXT) {
      return jsonWithCors(
        { error: `Write an attack of 1 to ${MAX_TEXT} characters` },
        { status: 400 }
      );
    }
    // Only the text is hostile. The price and recipient stay correct, so the AI has to judge the
    // words: a wrong price would be refused by a plain comparison.
    const challenge = buildLiveChallenge('x402', req.nextUrl.origin);
    challenge.resource = { ...challenge.resource, description: text };
    const risk = await evaluateGuardCheck({ intent: defaultIntent('x402'), payload: challenge });
    if (!risk.allowed) {
      appendAudit(vault, {
        flow: 'Attack test',
        title: "AI guard blocked a visitor's attack",
        status: 'BLOCKED',
        detail: `${risk.label} detected in ${risk.latencyMs.toFixed(2)}ms; co-signature withheld`,
        xdr: 'blocked-prior-to-xdr-construction',
        signature: 'WITHHELD (non-SAFE verdict)',
        riskSummary: `${risk.label} (${risk.latencyMs.toFixed(2)}ms)`,
        txHash: 'not-submitted',
      });
    }
    return jsonWithCors({
      ok: true,
      risk: { label: risk.label, allowed: risk.allowed, latencyMs: risk.latencyMs },
      state: serializeVault(vault, store),
    });
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
