import 'server-only';
import {
  DOMAIN_CONTEXTS,
  TestnetError,
  VETO_ERROR_CODES,
  XLM_SAC,
  deriveFleet,
  encodeBase64Json,
  encodeMuxedAddress,
  ensureVaultDeployed,
  getEscalationDigest,
  prepareVaultPayment,
  readFleetVersions,
  submitAndConfirm,
  submitBypassAttempt,
  submitEscalation,
  submitEscalationApproval,
  submitEscalationRejection,
  submitFleetDeploy,
  submitFleetUpgrade,
  submitKillSwitch,
  submitSubBudgetConfig,
  submitSubBudgetDeposit,
  submitSubBudgetSpend,
  submitTheftAttempt,
  withVaultLock,
  type CheckRiskResult,
  type PasskeyAssertion,
  type PaymentRequiredV2,
  type SubmittedTx,
} from '@veto402/sdk';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { formatXlm } from '../format';
import type { AuditEntry, EscalationItem, SubBudgetItem, VaultState } from '../types';
import { describeCall, syncVault } from './chain-sync';
import { evaluateAndCoSign } from './guard';
import { DEMO_MERCHANT } from './testnet';
import {
  QuantumLockdownError,
  appendAudit,
  explorerTxUrl,
  getActiveVault,
  parseSubBudgetInput,
  parseSweepDestination,
  serializeVault,
  type InternalVault,
} from './vault-store';
import { buildLiveChallenge, verifyX402SignatureAndSettle } from './x402';

const RISK_SIGNATURE = `ML-DSA-44(${DOMAIN_CONTEXTS.RISK_OK})`;

function hexPreview(bytes: Uint8Array): string {
  return `0x${Buffer.from(bytes).toString('hex').slice(0, 96)}...`;
}

/** Adds a confirmed contract call to the activity log, worded the same way as synced history. */
function record(
  vault: InternalVault,
  tx: SubmittedTx,
  call: { fn: string; args: unknown[]; contract?: string; successful?: boolean },
  extra: Pick<AuditEntry, 'detail' | 'signature'> & { riskSummary?: string }
): void {
  const described = describeCall(vault, {
    contract: vault.contractId,
    successful: true,
    ...call,
  })!;
  appendAudit(vault, {
    riskSummary: 'Not an AI-checked payment',
    ...described,
    ...extra,
    xdr: tx.xdr,
    txHash: tx.txHash,
    explorerUrl: explorerTxUrl(tx.txHash),
  });
}

/** Loads the vault's real state and deploys it on first use. Callers must hold the vault lock. */
async function deployIfNeeded(vault: InternalVault): Promise<void> {
  await syncVault(vault);
  if (vault.liveOnTestnet) return;
  const deployed = await ensureVaultDeployed(vault);
  vault.liveOnTestnet = true;
  const agent = vault.agentKeypair.publicKey();
  vault.friendbotStatus = `Funded by Friendbot (${agent.slice(0, 6)}…${agent.slice(-4)})`;
  const genesis = vault.auditLog[0];
  if (deployed && genesis) {
    genesis.title = 'Vault created on Stellar Testnet';
    genesis.txHash = deployed.txHash;
    genesis.xdr = deployed.xdr;
    genesis.signature = `Ed25519(${agent.slice(0, 8)}...)`;
    genesis.explorerUrl = explorerTxUrl(deployed.txHash);
    genesis.simulated = false;
  }
}

/** Runs one on-chain action for a session's vault, refusing it if the vault is frozen. */
async function withLiveVault<T>(
  vaultId: string | undefined,
  sessionId: string,
  work: (vault: InternalVault) => Promise<T>
): Promise<T & { state: VaultState }> {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  const result = await withVaultLock(vault.contractId, async () => {
    await deployIfNeeded(vault);
    if (vault.quantumLockdown) throw new QuantumLockdownError();
    return work(vault);
  });
  return { ...result, state: serializeVault(vault, store) };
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

export function defaultIntent(protocol: 'x402' | 'mpp'): string {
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
        flow: 'Payment',
        title: 'AI guard blocked the payment',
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
    record(
      vault,
      tx,
      {
        fn: 'transfer',
        contract: XLM_SAC,
        args: [vault.contractId, accept.payTo, accept.amount],
      },
      {
        detail: `SAFE (${risk!.latencyMs.toFixed(2)}ms) · ${protocol === 'mpp' ? 'MPP' : 'x402'} · co-signed by the AI guard`,
        signature,
        riskSummary: `${risk!.label} · confidence=${(risk!.confidence * 100).toFixed(1)}% · ${risk!.latencyMs.toFixed(2)}ms`,
      }
    );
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
    record(
      vault,
      tx,
      {
        fn: 'transfer',
        contract: XLM_SAC,
        args: [vault.contractId, accept.payTo, accept.amount],
        successful: false,
      },
      {
        detail: error,
        signature: 'Ed25519 agent key only (ML-DSA-44 co-signature missing)',
        riskSummary: 'Rejected on-chain (#4109 MissingRiskCoSignature)',
      }
    );
    return { tx, error };
  });
}

const THEFT_AMOUNT = '50000000';

/** Tries to pay a stranger with valid agent and AI guard signatures. The vault must refuse. */
export async function stealOnTestnet(vault: InternalVault) {
  const thief = Keypair.random().publicKey();
  return withVaultLock(vault.contractId, async () => {
    await deployIfNeeded(vault);
    const tx = await submitTheftAttempt(vault, thief, THEFT_AMOUNT);
    const name = Object.entries(VETO_ERROR_CODES).find(([, code]) => code === tx.errorCode)?.[0];
    const error = `Transaction FAILED on Stellar Testnet: ${name ?? 'vault error'} (#${tx.errorCode})`;
    record(
      vault,
      tx,
      {
        fn: 'transfer',
        contract: XLM_SAC,
        args: [vault.contractId, thief, THEFT_AMOUNT],
        successful: false,
      },
      {
        detail: `${error}. The payment had valid signatures from the agent and the AI guard`,
        signature: `Ed25519 agent key + ${RISK_SIGNATURE}`,
        riskSummary: 'Attack test: the AI guard was assumed to be fooled',
      }
    );
    return { tx, thief, amount: THEFT_AMOUNT, error };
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
    if (vault.quantumLockdown) throw new QuantumLockdownError('This vault is already in lockdown');
    const tx = await submitKillSwitch(vault, sweepTo);
    vault.quantumLockdown = true;
    vault.killSwitchSweepTo = sweepTo;
    vault.killSwitchTxHash = tx.txHash;
    const explorerUrl = explorerTxUrl(tx.txHash);
    record(
      vault,
      tx,
      { fn: 'trigger_kill_switch', args: [sweepTo] },
      {
        detail: 'Signed with the ML-DSA-65 root key. Agent and passkey signatures no longer work',
        signature: `ML-DSA-65(${DOMAIN_CONTEXTS.KILLSWITCH}) ${hexPreview(tx.sigData)}`,
      }
    );
    return { txHash: tx.txHash, explorerUrl, state: serializeVault(vault, store) };
  });
}

export async function proposeOnTestnet(
  vaultId: string | undefined,
  input: { merchant?: string; amount?: string | number; reason?: string },
  sessionId: string
) {
  return withLiveVault(vaultId, sessionId, async (vault) => {
    const merchant = input.merchant || DEMO_MERCHANT;
    if (!StrKey.isValidEd25519PublicKey(merchant) && !StrKey.isValidContract(merchant)) {
      throw new Error(`Invalid merchant address "${merchant}"`);
    }
    const amount = String(input.amount ?? BigInt(vault.policy.perTxCap) * 5n);
    const reason = input.reason ?? 'This purchase is above the limit per payment';
    const tx = await submitEscalation(vault, { merchant, amount, reason });
    const escalation: EscalationItem = {
      id: `esc_${tx.id}`,
      txId: tx.id,
      merchant,
      amount,
      asset: XLM_SAC,
      reason,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      xdr: tx.xdr,
    };
    vault.escalations.unshift(escalation);
    record(
      vault,
      tx,
      { fn: 'propose_escalation', args: ['', '', '', amount] },
      {
        detail: `Above the ${formatXlm(vault.policy.perTxCap)} limit per payment, so it needs a passkey`,
        signature: 'Waiting for a passkey signature',
      }
    );
    return { escalation };
  });
}

function findEscalation(vault: InternalVault, escalationId?: string): EscalationItem {
  const found = vault.escalations.find((e) =>
    escalationId ? e.id === escalationId : e.status === 'PENDING'
  );
  if (!found) throw new Error('No matching approval request was found');
  return found;
}

/** The digest a device passkey must sign to approve one request. */
export async function escalationChallenge(
  vaultId: string | undefined,
  escalationId: string | undefined,
  sessionId: string
): Promise<{ challenge: string }> {
  const { vault } = getActiveVault(vaultId, sessionId);
  await syncVault(vault);
  const digest = await getEscalationDigest(vault, findEscalation(vault, escalationId).txId);
  return { challenge: Buffer.from(digest).toString('base64url') };
}

export async function resolveOnTestnet(
  vaultId: string | undefined,
  input: {
    escalationId?: string;
    decision: 'approve' | 'reject';
    webauthnAssertion?: {
      signatureHex?: string;
      clientDataJson?: string;
      authenticatorDataHex?: string;
    };
  },
  sessionId: string
) {
  return withLiveVault(vaultId, sessionId, async (vault) => {
    const target = findEscalation(vault, input.escalationId);
    if (input.decision === 'reject') {
      const tx = await submitEscalationRejection(vault, target.txId);
      target.status = 'REJECTED';
      target.passkeyVerified = false;
      record(
        vault,
        tx,
        { fn: 'cancel_escalation', args: [target.txId] },
        { detail: `${formatXlm(target.amount)} was not paid`, signature: 'No payment was signed' }
      );
      return { escalation: target };
    }

    const given = input.webauthnAssertion;
    const assertion: PasskeyAssertion | undefined =
      given?.signatureHex && given.clientDataJson && given.authenticatorDataHex
        ? {
            signature: Buffer.from(given.signatureHex, 'hex'),
            authenticatorData: Buffer.from(given.authenticatorDataHex, 'hex'),
            clientDataJson: given.clientDataJson,
          }
        : undefined;
    const tx = await submitEscalationApproval(vault, target.txId, assertion);
    target.status = 'APPROVED';
    target.txHash = tx.txHash;
    target.passkeyVerified = true;
    target.xdr = tx.xdr;
    target.signature = assertion
      ? `secp256r1 device passkey: ${given!.signatureHex!.slice(0, 64)}...`
      : 'secp256r1 demo approval key';
    record(
      vault,
      tx,
      { fn: 'approve_escalation', args: [target.txId] },
      {
        detail: `Paid ${formatXlm(target.amount)} once. The limit per payment stays ${formatXlm(vault.policy.perTxCap)}`,
        signature: target.signature,
        riskSummary: 'Approved by a person; the vault verified the passkey and the ML-DSA-44 co-signature',
      }
    );
    return { escalation: target };
  });
}

export async function subBudgetOnTestnet(
  vaultId: string | undefined,
  input: { action: 'create' | 'deposit' | 'spend'; subId: string; amount?: string },
  sessionId: string,
  origin: string
) {
  const { subId, amount } = parseSubBudgetInput(input);
  return withLiveVault(vaultId, sessionId, async (vault) => {
    const current: SubBudgetItem = vault.subBudgets[subId] ?? {
      subId,
      muxedAddress: encodeMuxedAddress(vault.contractId, BigInt(subId)),
      cap: '0',
      balance: '0',
      spent: '0',
    };
    const save = (tx: SubmittedTx, change: Partial<SubBudgetItem>) => {
      const subBudget = { ...current, ...change, lastTxHash: tx.txHash };
      vault.subBudgets[subId] = subBudget;
      return { subBudget, txHash: tx.txHash, explorerUrl: explorerTxUrl(tx.txHash) };
    };

    if (input.action === 'create') {
      const tx = await submitSubBudgetConfig(vault, subId, amount);
      record(
        vault,
        tx,
        { fn: 'configure_sub_budget', args: [subId, '', '', amount] },
        {
          detail: `Address ${current.muxedAddress}`,
          signature: `ML-DSA-65(${DOMAIN_CONTEXTS.POLICY_UPDATE})`,
        }
      );
      return save(tx, { cap: amount });
    }

    if (input.action === 'deposit') {
      const tx = await submitSubBudgetDeposit(vault, subId, amount);
      record(
        vault,
        tx,
        { fn: 'deposit_sub_budget', args: ['', '', '', amount] },
        {
          detail: `Sub-budget ${subId} · ${current.muxedAddress}`,
          signature: `Ed25519(${vault.agentKeypair.publicKey().slice(0, 8)}...)`,
        }
      );
      return save(tx, { balance: (BigInt(current.balance) + BigInt(amount)).toString() });
    }

    const challenge: PaymentRequiredV2 = {
      x402Version: 2,
      resource: {
        url: `${origin}/api/x402/approved`,
        description: `Approved Stellar weather telemetry API call - ${formatXlm(amount)} (${amount} stroops)`,
      },
      accepts: [{ ...buildLiveChallenge('x402', origin).accepts[0]!, amount }],
    };
    let risk: CheckRiskResult | undefined;
    const tx = await submitSubBudgetSpend(
      vault,
      subId,
      DEMO_MERCHANT,
      amount,
      guardedCoSigner(
        vault,
        challenge,
        `Pay ${formatXlm(amount)} (${amount} stroops) to approved weather telemetry API`,
        (res) => {
          risk = res;
        }
      )
    );
    if (!tx) throw new Error(`Blocked by VetoGuard (${risk!.label})`);
    record(
      vault,
      tx,
      { fn: 'spend_sub_budget', args: [subId, '', '', amount] },
      {
        detail: 'Other sub-budgets are untouched',
        signature: RISK_SIGNATURE,
        riskSummary: `${risk!.label} · ${risk!.latencyMs.toFixed(2)}ms`,
      }
    );
    return save(tx, {
      balance: (BigInt(current.balance) - BigInt(amount)).toString(),
      spent: (BigInt(current.spent) + BigInt(amount)).toString(),
    });
  });
}

export async function fleetOnTestnet(
  vaultId: string | undefined,
  input: { action: 'deploy' | 'upgrade'; tag?: string; wasmHash?: string },
  sessionId: string
) {
  return withLiveVault(vaultId, sessionId, async (vault) => {
    const tag = input.tag?.trim() || vault.fleetTag;
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(tag)) {
      throw new Error('Use 1 to 32 letters, numbers, dashes or underscores for the fleet name');
    }
    const fleet = deriveFleet(vault, tag);
    if (input.action === 'deploy') {
      const tx = await submitFleetDeploy(vault, tag);
      vault.fleetTag = tag;
      vault.fleetVersion = 'v1';
      vault.fleetFactoryId = fleet.factoryId;
      vault.fleetVaultIds = fleet.vaultIds;
      vault.fleetDeployTxHash = tx.txHash;
      vault.fleetUpgradeTxHash = undefined;
      record(
        vault,
        tx,
        { fn: 'deploy_and_init_vault', contract: fleet.factoryId, args: ['', '', tag] },
        {
          detail: `${fleet.vaultIds.length} vaults share factory ${fleet.factoryId.slice(0, 8)}...`,
          signature: `Ed25519(${vault.agentKeypair.publicKey().slice(0, 8)}...)`,
        }
      );
      return { txHash: tx.txHash, explorerUrl: explorerTxUrl(tx.txHash) };
    }

    const hash = (input.wasmHash?.trim() || vault.fleetWasmHash).replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error('Invalid Wasm hash: expected 64-character hex SHA-256 digest');
    }
    const tx = await submitFleetUpgrade(vault, tag, hash);
    const versions = await readFleetVersions(vault, tag);
    const upgraded = versions.every((version) => version === 2);
    vault.fleetTag = tag;
    vault.fleetVersion = upgraded ? 'v2' : 'v1';
    vault.fleetFactoryId = fleet.factoryId;
    vault.fleetVaultIds = fleet.vaultIds;
    vault.fleetWasmHash = hash;
    vault.fleetUpgradeTxHash = tx.txHash;
    record(
      vault,
      tx,
      { fn: 'upgrade_fleet', contract: fleet.factoryId, args: ['', tag] },
      {
        detail: `One transaction moved ${versions.length} vaults. They now report versions ${versions.join(', ')}`,
        signature: `Ed25519(${vault.agentKeypair.publicKey().slice(0, 8)}...)`,
      }
    );
    return { txHash: tx.txHash, explorerUrl: explorerTxUrl(tx.txHash) };
  });
}

/** Failure body for the action routes: a vault refusal is a 403, network trouble is a 502. */
export function describeActionError(err: unknown): { status: number; body: Record<string, unknown> } {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof QuantumLockdownError) {
    return {
      status: 403,
      body: { ok: false, errorCode: err.errorCode, error: message, errorReason: message },
    };
  }
  if (err instanceof TestnetError) {
    return {
      status: err.contractCode === undefined ? 502 : 403,
      body: { ok: false, errorCode: err.contractCode, error: message, errorReason: message },
    };
  }
  return { status: 400, body: { ok: false, error: message, errorReason: message } };
}

/** Shared failure response for payments. Never a fake hash. */
export function describeTestnetFailure(vault: InternalVault, err: unknown) {
  const reason = err instanceof Error ? err.message : String(err);
  const contractCode = err instanceof TestnetError ? err.contractCode : undefined;
  if (contractCode === VETO_ERROR_CODES.QuantumLockdownActive) vault.quantumLockdown = true;
  if (contractCode !== undefined) {
    appendAudit(vault, {
      flow: 'Payment',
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
