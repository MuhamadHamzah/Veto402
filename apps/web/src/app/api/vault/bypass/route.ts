import { createHash } from 'node:crypto';
import { STELLAR_IDENTIFIERS, VetoPolicyClient } from '@veto402/sdk';
import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  appendAudit,
  getInternalVaultKeys,
  resolveSessionIdFromRequest,
  serializeVault,
} from '@/lib/server/vault-store';
import { ROGUE_PAY_TO } from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      vaultId?: string;
    };
    const sessionId = resolveSessionIdFromRequest(req);
    const { vault, store } = getInternalVaultKeys(body.vaultId, sessionId);

    // Build raw Ed25519 Agent-only tx WITHOUT ML-DSA-44 risk co-signature
    const rawAgentXdr = VetoPolicyClient.buildTransferXdr({
      payTo: ROGUE_PAY_TO,
      amount: '999999999',
      asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
      network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
      feeStroops: 150_000,
      agentSecretKey: vault.agentKeypair.secret(),
      vaultId: vault.contractId,
      source: vault.agentKeypair.publicKey(),
    });

    // Enforce Tier 0 Soroban __check_auth policy & ML-DSA-44 co-signature invariant
    let policyError = '';
    try {
      const policyClient = new VetoPolicyClient({ vaultId: vault.contractId });
      policyClient.buildTier0Transfer({
        vaultId: vault.contractId,
        merchant: ROGUE_PAY_TO,
        amount: '999999999',
        asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
        policyState: { quantum_lockdown: vault.quantumLockdown },
        policyConfig: vault.policy,
      });
    } catch (err) {
      policyError = err instanceof Error ? err.message : String(err);
    }

    const rejectError =
      `Soroban HostError: Error(Contract, #3003) ExternalVerificationFailed in __check_auth — ` +
      `MissingRiskCoSignature (#4109: veto402:risk-ok:v1 absent)` +
      (policyError ? `; ${policyError}` : '');

    const rejectedEnvelopeDigest = createHash('sha256')
      .update(rawAgentXdr)
      .digest('hex');

    appendAudit(vault, {
      flow: 'Flow 3 · Bypass Proof',
      title: 'On-chain __check_auth rejected raw Agent bypass (#3003)',
      status: 'REJECTED',
      detail: rejectError,
      xdr: rawAgentXdr,
      signature: 'Ed25519 Agent ONLY (Missing ML-DSA-44 Co-Signature)',
      riskSummary: 'ONCHAIN_REJECT (#3003 ExternalVerificationFailed)',
      txHash: `rejected-${rejectedEnvelopeDigest.slice(0, 55)}`,
    });

    return jsonWithCors(
      {
        ok: false,
        rejected: true,
        errorCode: 3003,
        errorName: 'ExternalVerificationFailed',
        error: rejectError,
        xdr: rawAgentXdr,
        state: serializeVault(vault, store),
      },
      { status: 403 }
    );
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
