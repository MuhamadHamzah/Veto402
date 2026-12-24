import 'server-only';
import {
  DOMAIN_CONTEXTS,
  encodeBase64Json,
  type CheckRiskResult,
  type PaymentRequiredV2,
} from '@veto402/sdk';
import type { VaultState } from '../types';
import { evaluateAndCoSign } from './guard';
import {
  TestnetError,
  ensureVaultDeployed,
  prepareVaultPayment,
  submitAndConfirm,
  submitBypassAttempt,
  submitKillSwitch,
  withVaultLock,
  type SubmittedTx,
} from './testnet';
import {
  appendAudit,
  explorerTxUrl,
  getActiveVault,
  parseSweepDestination,
  serializeVault,
  type InternalVault,
} from './vault-store';
import { buildLiveChallenge, verifyX402SignatureAndSettle } from './x402';

const RISK_SIGNATURE = `ML-DSA-44(${DOMAIN_CONTEXTS.RISK_OK})`;

function hexPreview(bytes: Uint8Array): string {
  return `0x${Buffer.from(bytes).toString('hex').slice(0, 96)}...`;
}

/** Deploys the vault on first use. Callers must hold the vault lock. */
async function deployIfNeeded(vault: InternalVault): Promise<void> {
  if (vault.liveOnTestnet) return;
  const deployed = await ensureVaultDeployed(vault);
  vault.liveOnTestnet = true;
  vault.friendbotStatus = `Friendbot Funded (${vault.agentKeypair.publicKey().slice(0, 8)}...)`;
  if (!deployed) return;
  vault.fleetDeployTxHash = deployed.txHash;
  const genesis = vault.auditLog[0];
  if (genesis) {
    genesis.title = `Deployed ${vault.contractId.slice(0, 8)}... via CAP-85 Factory`;
    genesis.txHash = deployed.txHash;
    genesis.xdr = deployed.xdr;
    genesis.signature = `Ed25519(${vault.agentKeypair.publicKey().slice(0, 8)}...)`;
    genesis.explorerUrl = explorerTxUrl(deployed.txHash);
    genesis.simulated = false;
  }
}

export async function provisionVault(
  vaultId: string | undefined,
  sessionId: string
): Promise<VaultState> {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  await withVaultLock(vault.contractId, () => deployIfNeeded(vault));
  return serializeVault(vault, store);
}

function guardedCoSigner(
  vault: InternalVault,
  challenge: PaymentRequiredV2,
  intent: string,
  onResult: (risk: CheckRiskResult) => void = () => undefined
) {
  return async (digest: Uint8Array): Promise<Uint8Array | null> => {
    const res = await evaluateAndCoSign({
      intent,
      payload: challenge,
      txDigest: digest,
      riskSigner: vault.riskSigner,
    });
    onResult(res);
    return res.allowed && res.sigData ? res.sigData : null;
  };
}

function defaultIntent(protocol: 'x402' | 'mpp'): string {
  return protocol === 'mpp'
    ? 'Pay 0.01 XLM (100000 stroops) to approved MPP charge endpoint'
    : 'Pay 0.01 XLM (100000 stroops) to approved weather telemetry API';
}

export type LivePaymentResult =
  | { kind: 'settled'; risk: CheckRiskResult; tx: SubmittedTx; signature: string }
  | { kind: 'blocked'; risk: CheckRiskResult };

export async function payOnTestnet(
  vault: InternalVault,
  protocol: 'x402' | 'mpp',
  origin: string,
  customIntent?: string
): Promise<LivePaymentResult> {
  const challenge = buildLiveChallenge(protocol, origin);
  const accept = challenge.accepts[0]!;
  let risk: CheckRiskResult | undefined;
  let signature = '';
  const guard = guardedCoSigner(
    vault,
    challenge,
    customIntent ?? defaultIntent(protocol),
    (res) => {
      risk = res;
    }
  );

  return withVaultLock(vault.contractId, async () => {
    await deployIfNeeded(vault);
    const prepared = await prepareVaultPayment(
      vault,
      accept.payTo,
      accept.amount,
      async (digest) => {
        const sigData = await guard(digest);
        if (sigData) signature = `${RISK_SIGNATURE}: ${hexPreview(sigData)}`;
        return sigData;
      }
    );
    if (!prepared) {
      appendAudit(vault, {
        flow: 'Flow 2 · Guardrail Block',
        title: `VetoGuard refused payment (${risk!.label})`,
        status: 'BLOCKED',
        detail: `VetoGuard-ONNX (${risk!.latencyMs.toFixed(2)}ms) returned ${risk!.label}`,
        xdr: 'blocked-prior-to-xdr-construction',
        signature: 'WITHHELD (non-SAFE verdict)',
        riskSummary: `${risk!.label} (${risk!.latencyMs.toFixed(2)}ms)`,
        txHash: 'not-submitted',
      });
      return { kind: 'blocked', risk: risk! };
    }

    // The merchant checks the signed envelope against its quote before it is broadcast.
    const verified = verifyX402SignatureAndSettle(
      encodeBase64Json({
        x402Version: 2,
        accepted: accept,
        payload: {
          transaction: prepared.xdr,
          amount: accept.amount,
          payTo: accept.payTo,
          asset: accept.asset,
          payer: vault.contractId,
        },
      }),
      challenge
    );
    if (!verified.ok) throw new TestnetError(verified.errorReason);

    const tx = await submitAndConfirm(prepared.xdr);
    appendAudit(vault, {
      flow: protocol === 'mpp' ? 'Flow 2 · Approved MPP' : 'Flow 2 · Approved x402',
      title: `Settled ${accept.amount} stroops XLM on Stellar Testnet`,
      status: 'SETTLED',
      detail: `SAFE (${risk!.latencyMs.toFixed(2)}ms) · ML-DSA-44 risk-ok · tx=${tx.txHash.slice(0, 12)}...`,
      xdr: tx.xdr,
      signature,
      riskSummary: `${risk!.label} · confidence=${(risk!.confidence * 100).toFixed(1)}% · ${risk!.latencyMs.toFixed(2)}ms`,
      txHash: tx.txHash,
      explorerUrl: explorerTxUrl(tx.txHash),
    });
    return { kind: 'settled', risk: risk!, tx, signature };
  });
}

export async function bypassOnTestnet(
  vault: InternalVault,
  origin: string
): Promise<{ tx: SubmittedTx; error: string }> {
  const challenge = buildLiveChallenge('x402', origin);
  const accept = challenge.accepts[0]!;
  return withVaultLock(vault.contractId, async () => {
    await deployIfNeeded(vault);
    const tx = await submitBypassAttempt(
      vault,
      accept.payTo,
      accept.amount,
      guardedCoSigner(vault, challenge, defaultIntent('x402'))
    );
    const error =
      'Transaction FAILED on Stellar Testnet: __check_auth rejected the agent key because the AI co-signature is missing (#4109 MissingRiskCoSignature)';
    appendAudit(vault, {
      flow: 'Flow 3 · Bypass Proof',
      title: 'On-chain __check_auth rejected raw Agent bypass (#4109)',
      status: 'REJECTED',
      detail: error,
      xdr: tx.xdr,
      signature: 'Ed25519 Agent ONLY (Missing ML-DSA-44 Co-Signature)',
      riskSummary: 'ONCHAIN_REJECT (#4109 MissingRiskCoSignature)',
      txHash: tx.txHash,
      explorerUrl: explorerTxUrl(tx.txHash),
    });
    return { tx, error };
  });
}

export async function killSwitchOnTestnet(
  vaultId: string | undefined,
  rawSweepTo: string | undefined,
  sessionId: string
): Promise<{ txHash: string; explorerUrl: string; state: VaultState }> {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  const sweepTo = parseSweepDestination(rawSweepTo);
  return withVaultLock(vault.contractId, async () => {
    await deployIfNeeded(vault);
    const tx = await submitKillSwitch(vault, sweepTo);
    vault.quantumLockdown = true;
    vault.killSwitchSweepTo = sweepTo;
    vault.killSwitchTxHash = tx.txHash;
    const explorerUrl = explorerTxUrl(tx.txHash);
    appendAudit(vault, {
      flow: 'Flow 5 · Kill-Switch',
      title: `Quantum Kill-Switch LOCKDOWN & Sweep to ${sweepTo.slice(0, 8)}...`,
      status: 'LOCKDOWN',
      detail: `ML-DSA-65 signed context="${DOMAIN_CONTEXTS.KILLSWITCH}"; Ed25519 & Passkey permanently frozen`,
      xdr: tx.xdr,
      signature: `ML-DSA-65(${DOMAIN_CONTEXTS.KILLSWITCH}) ${hexPreview(tx.sigData)}`,
      riskSummary: 'QUANTUM_LOCKDOWN_ACTIVE',
      txHash: tx.txHash,
      explorerUrl,
    });
    return { txHash: tx.txHash, explorerUrl, state: serializeVault(vault, store) };
  });
}

/** Shared failure response: a vault refusal is a 403, network trouble is a 502. Never a fake hash. */
export function describeTestnetFailure(vault: InternalVault, err: unknown) {
  const reason = err instanceof Error ? err.message : String(err);
  const contractCode = err instanceof TestnetError ? err.contractCode : undefined;
  if (contractCode === 4102) vault.quantumLockdown = true;
  if (contractCode !== undefined) {
    appendAudit(vault, {
      flow: 'Flow 2 · Vault Reject',
      title: `Vault rules rejected the payment (#${contractCode})`,
      status: 'REJECTED',
      detail: `${reason}. Caught in simulation, so nothing was sent.`,
      xdr: 'rejected-in-simulation',
      signature: 'REJECTED by __check_auth',
      riskSummary: `VAULT_REJECT (#${contractCode})`,
      txHash: 'not-submitted',
    });
    return { status: 403, body: { ok: false, errorCode: contractCode, errorReason: reason } };
  }
  return {
    status: 502,
    body: {
      ok: false,
      networkError: true,
      errorReason: `Payment was not confirmed on Stellar Testnet: ${reason}`,
    },
  };
}
