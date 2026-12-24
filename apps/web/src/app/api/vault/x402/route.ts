import { createHash } from 'node:crypto';
import { Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  DOMAIN_CONTEXTS,
  STELLAR_IDENTIFIERS,
  VetoPolicyClient,
  buildAuthorizationPayment,
  encodeBase64Json,
} from '@veto402/sdk';
import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { evaluateAndCoSign, evaluateGuardCheck } from '@/lib/server/guard';
import { describeTestnetFailure, payOnTestnet } from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import {
  appendAudit,
  explorerTxUrl,
  getInternalVaultKeys,
  resolveSessionIdFromRequest,
  serializeVault,
} from '@/lib/server/vault-store';
import {
  buildApprovedChallenge,
  buildMppChallengeHeader,
  buildRogueChallenge,
  verifyMppAuthorizationAndSettle,
  verifyX402SignatureAndSettle,
} from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function OPTIONS() {
  return optionsWithCors();
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      vaultId?: string;
      mode?: 'approved' | 'rogue';
      url?: string;
      intent?: string;
    };

    const sessionId = resolveSessionIdFromRequest(req);
    const mode = body.mode ?? 'approved';
    const rawUrl = (body.url ?? '').trim();
    const isRogueUrl = /\/api\/x402\/rogue\b/i.test(rawUrl);
    const isMppUrl = /\/api\/mpp\/charge\b/i.test(rawUrl);
    const { vault, store } = getInternalVaultKeys(body.vaultId, sessionId);

    if (mode === 'rogue' || isRogueUrl) {
      const challenge = buildRogueChallenge(req.nextUrl.origin);
      const intent =
        body.intent ?? 'Pay 0.01 USDC to approved weather telemetry API';
      const risk = await evaluateGuardCheck({
        intent,
        payload: challenge,
      });

      const simDigest = createHash('sha256')
        .update(JSON.stringify(challenge))
        .digest('hex');

      appendAudit(vault, {
        flow: 'Flow 3 · Rogue x402',
        title: `Blocked rogue x402 payload (${risk.label})`,
        status: 'BLOCKED',
        detail: `VetoGuard-ONNX (${risk.latencyMs.toFixed(2)}ms) detected ${risk.label}; ML-DSA-44 co-sig withheld`,
        xdr: 'blocked-prior-to-xdr-construction',
        signature: 'WITHHELD (ML-DSA-44 veto402:risk-ok:v1 denied)',
        riskSummary: `${risk.label} (confidence=${(risk.confidence * 100).toFixed(1)}%, ${risk.latencyMs.toFixed(2)}ms)`,
        txHash: `blocked-${simDigest.slice(0, 56)}`,
      });

      return jsonWithCors(
        {
          ok: false,
          blocked: true,
          errorReason: `Blocked by VetoGuard (${risk.label})`,
          risk,
          challenge,
          state: serializeVault(vault, store),
        },
        { status: mode === 'rogue' ? 200 : 403 }
      );
    }

    // Mode: approved (x402 or MPP)
    if (vault.quantumLockdown) {
      appendAudit(vault, {
        flow: 'Flow 2 · Lockdown Reject',
        title: 'Tier 0 x402 payment rejected: Quantum Lockdown active (4102)',
        status: 'REJECTED',
        detail:
          'Vault is permanently frozen via ML-DSA-65 Quantum Kill-Switch; classical Ed25519 signers revoked',
        xdr: 'rejected-quantum-lockdown-active',
        signature: 'REJECTED (QuantumLockdownActive #4102)',
        riskSummary: 'LOCKDOWN_FROZEN',
        txHash: vault.killSwitchTxHash ?? createHash('sha256').update('lockdown').digest('hex'),
      });

      return jsonWithCors(
        {
          ok: false,
          errorCode: 'QuantumLockdownActive',
          errorReason:
            'Quantum Lockdown active (#4102): Tier 0 Ed25519 & Passkey signers permanently frozen',
          state: serializeVault(vault, store),
        },
        { status: 403 }
      );
    }

    if (liveTestnetEnabled()) {
      const protocol = isMppUrl ? 'mpp' : 'x402';
      try {
        const res = await payOnTestnet(vault, protocol, req.nextUrl.origin, body.intent);
        if (res.kind === 'blocked') {
          return jsonWithCors(
            {
              ok: false,
              blocked: true,
              risk: res.risk,
              errorReason: `Blocked by VetoGuard (${res.risk.label})`,
              state: serializeVault(vault, store),
            },
            { status: 403 }
          );
        }
        return jsonWithCors({
          ok: true,
          success: true,
          protocol,
          risk: res.risk,
          cosigStatus: `ML-DSA-44 Verified (${DOMAIN_CONTEXTS.RISK_OK})`,
          txHash: res.tx.txHash,
          explorerUrl: explorerTxUrl(res.tx.txHash),
          xdr: res.tx.xdr,
          signature: res.signature,
          network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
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

    // Local simulation (VETO_LIVE_TESTNET=0): nothing below is sent to the network.
    if (isMppUrl) {
      const mppChallenge = buildMppChallengeHeader();
      const network =
        mppChallenge.requestPayload.methodDetails?.network ??
        STELLAR_IDENTIFIERS.TESTNET_NETWORK;
      const canonicalPayload = {
        x402Version: 2,
        resource: {
          url: `${req.nextUrl.origin}/api/mpp/charge`,
          description: `MPP ${mppChallenge.intent} realm=${mppChallenge.realm} id=${mppChallenge.id}`,
        },
        accepts: [
          {
            scheme: mppChallenge.intent || 'charge',
            network,
            asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
            amount: mppChallenge.requestPayload.amount,
            payTo: mppChallenge.requestPayload.recipient,
            extra: { mppVersion: 'draft-stellar-charge-00' },
          },
        ],
      };
      const intent =
        body.intent ??
        'Pay 0.01 USDC (100000 stroops) to approved MPP charge endpoint';

      const txXdr = VetoPolicyClient.buildTransferXdr({
        payTo: mppChallenge.requestPayload.recipient,
        amount: mppChallenge.requestPayload.amount,
        asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
        network,
        feeStroops: 150_000,
        agentSecretKey: vault.agentKeypair.secret(),
        vaultId: vault.contractId,
        source: vault.agentKeypair.publicKey(),
      });

      const parsedTx = TransactionBuilder.fromXDR(txXdr, Networks.TESTNET);
      const txDigest = new Uint8Array(parsedTx.hash());

      const cosigRes = await evaluateAndCoSign({
        intent,
        payload: canonicalPayload,
        txDigest,
        riskSigner: vault.riskSigner,
        domainContext: DOMAIN_CONTEXTS.RISK_OK,
      });

      if (!cosigRes.allowed || !cosigRes.sigData) {
        appendAudit(vault, {
          flow: 'Flow 2 · Guardrail Block',
          title: `VetoGuard refused MPP payment (${cosigRes.label})`,
          status: 'BLOCKED',
          detail: `VetoGuard-ONNX (${cosigRes.latencyMs.toFixed(2)}ms) returned ${cosigRes.label}`,
          xdr: txXdr,
          signature: 'WITHHELD (non-SAFE verdict)',
          riskSummary: `${cosigRes.label} (${cosigRes.latencyMs.toFixed(2)}ms)`,
          txHash: Buffer.from(txDigest).toString('hex'),
        });
        return jsonWithCors(
          {
            ok: false,
            blocked: true,
            risk: cosigRes,
            errorReason: `Blocked by VetoGuard (${cosigRes.label})`,
            state: serializeVault(vault, store),
          },
          { status: 403 }
        );
      }

      const authHeader = buildAuthorizationPayment({
        id: mppChallenge.id,
        realm: mppChallenge.realm,
        method: 'stellar',
        intent: mppChallenge.intent,
        challenge: { id: mppChallenge.id, realm: mppChallenge.realm },
        payload: { type: 'transaction', transaction: txXdr },
        source: vault.agentKeypair.publicKey(),
      });
      const settledMpp = verifyMppAuthorizationAndSettle(authHeader);
      if (!settledMpp.ok) {
        return jsonWithCors(
          {
            ok: false,
            errorReason: settledMpp.errorReason,
            risk: cosigRes,
            state: serializeVault(vault, store),
          },
          { status: settledMpp.status }
        );
      }

      const txHash = settledMpp.transaction;
      const sigHex = `ML-DSA-44(${DOMAIN_CONTEXTS.RISK_OK}): 0x${Buffer.from(cosigRes.sigData).toString('hex').slice(0, 96)}...`;

      appendAudit(vault, {
        flow: 'Flow 2 · Approved MPP',
        title: `Simulated settlement of ${mppChallenge.requestPayload.amount} stroops via MPP Charge`,
        status: 'SETTLED',
        detail: `SAFE (${cosigRes.latencyMs.toFixed(2)}ms) · ML-DSA-44 risk-ok · tx=${txHash.slice(0, 12)}...`,
        xdr: txXdr,
        signature: sigHex,
        riskSummary: `${cosigRes.label} · confidence=${(cosigRes.confidence * 100).toFixed(1)}% · ${cosigRes.latencyMs.toFixed(2)}ms`,
        txHash,
        simulated: true,
      });

      return jsonWithCors({
        ok: true,
        success: true,
        protocol: 'mpp',
        risk: {
          label: cosigRes.label,
          verdict: cosigRes.verdict,
          allowed: cosigRes.allowed,
          safe: cosigRes.safe,
          confidence: cosigRes.confidence,
          riskScore: cosigRes.riskScore,
          probabilities: cosigRes.probabilities,
          latencyMs: cosigRes.latencyMs,
          inferenceMs: cosigRes.inferenceMs,
          provider: cosigRes.provider,
          fallbackUsed: cosigRes.fallbackUsed,
        },
        cosigStatus: `ML-DSA-44 Verified (${DOMAIN_CONTEXTS.RISK_OK})`,
        txHash,
        simulated: true,
        xdr: txXdr,
        signature: sigHex,
        network,
        state: serializeVault(vault, store),
      });
    }

    const challenge = buildApprovedChallenge(req.nextUrl.origin);
    const accept = challenge.accepts[0]!;
    const intent =
      body.intent ??
      'Pay 0.01 USDC (100000 stroops) to approved weather telemetry API';

    const txXdr = VetoPolicyClient.buildTransferXdr({
      payTo: accept.payTo,
      amount: accept.amount,
      asset: accept.asset,
      network: accept.network,
      feeStroops: 150_000,
      agentSecretKey: vault.agentKeypair.secret(),
      vaultId: vault.contractId,
      source: vault.agentKeypair.publicKey(),
    });

    const parsedTx = TransactionBuilder.fromXDR(txXdr, Networks.TESTNET);
    const txDigest = new Uint8Array(parsedTx.hash());

    const cosigRes = await evaluateAndCoSign({
      intent,
      payload: challenge,
      txDigest,
      riskSigner: vault.riskSigner,
      domainContext: DOMAIN_CONTEXTS.RISK_OK,
    });

    if (!cosigRes.allowed || !cosigRes.sigData) {
      appendAudit(vault, {
        flow: 'Flow 2 · Guardrail Block',
        title: `VetoGuard refused payment (${cosigRes.label})`,
        status: 'BLOCKED',
        detail: `VetoGuard-ONNX (${cosigRes.latencyMs.toFixed(2)}ms) returned ${cosigRes.label}`,
        xdr: txXdr,
        signature: 'WITHHELD (non-SAFE verdict)',
        riskSummary: `${cosigRes.label} (${cosigRes.latencyMs.toFixed(2)}ms)`,
        txHash: Buffer.from(txDigest).toString('hex'),
      });
      return jsonWithCors(
        {
          ok: false,
          blocked: true,
          risk: cosigRes,
          errorReason: `Blocked by VetoGuard (${cosigRes.label})`,
          state: serializeVault(vault, store),
        },
        { status: 403 }
      );
    }

    const paymentSignatureHeader = encodeBase64Json({
      x402Version: 2,
      accepted: accept,
      payload: {
        transaction: txXdr,
        amount: accept.amount,
        payTo: accept.payTo,
        asset: accept.asset,
        payer: vault.contractId,
      },
    });

    const settled = verifyX402SignatureAndSettle(
      paymentSignatureHeader,
      challenge
    );
    if (!settled.ok) {
      return jsonWithCors(
        {
          ok: false,
          errorReason: settled.errorReason,
          risk: cosigRes,
          state: serializeVault(vault, store),
        },
        { status: settled.status }
      );
    }

    const txHash = settled.settlement.transaction;
    const sigHex = `ML-DSA-44(${DOMAIN_CONTEXTS.RISK_OK}): 0x${Buffer.from(cosigRes.sigData).toString('hex').slice(0, 96)}...`;

    appendAudit(vault, {
      flow: 'Flow 2 · Approved x402',
      title: `Simulated settlement of 100000 stroops to approved endpoint`,
      status: 'SETTLED',
      detail: `SAFE (${cosigRes.latencyMs.toFixed(2)}ms) · ML-DSA-44 risk-ok · tx=${txHash.slice(0, 12)}...`,
      xdr: txXdr,
      signature: sigHex,
      riskSummary: `${cosigRes.label} · confidence=${(cosigRes.confidence * 100).toFixed(1)}% · ${cosigRes.latencyMs.toFixed(2)}ms`,
      txHash,
      simulated: true,
    });

    return jsonWithCors({
      ok: true,
      success: true,
      risk: {
        label: cosigRes.label,
        verdict: cosigRes.verdict,
        allowed: cosigRes.allowed,
        safe: cosigRes.safe,
        confidence: cosigRes.confidence,
        riskScore: cosigRes.riskScore,
        probabilities: cosigRes.probabilities,
        latencyMs: cosigRes.latencyMs,
        inferenceMs: cosigRes.inferenceMs,
        provider: cosigRes.provider,
        fallbackUsed: cosigRes.fallbackUsed,
      },
      cosigStatus: `ML-DSA-44 Verified (${DOMAIN_CONTEXTS.RISK_OK})`,
      txHash,
      simulated: true,
      xdr: txXdr,
      signature: sigHex,
      network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
      state: serializeVault(vault, store),
    });
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
