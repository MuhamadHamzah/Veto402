import type { NetworkName } from '@veto402/sdk/smart-account';

export const CONTROL_PLANE_TABS = [
  'overview',
  'x402',
  'escalations',
  'subbudgets',
  'fleet',
  'audit',
] as const;

export type ControlPlaneTab = (typeof CONTROL_PLANE_TABS)[number];

export type AuditStatus =
  | 'SETTLED'
  | 'BLOCKED'
  | 'REJECTED'
  | 'APPROVED'
  | 'LOCKDOWN'
  | 'CREATED'
  | 'UPGRADED'
  | 'DEPOSITED'
  | 'SPENT'
  | 'PROPOSED';

export interface AuditEntry {
  id: string;
  timestamp: string;
  flow: string;
  title: string;
  status: AuditStatus;
  detail: string;
  xdr: string;
  signature: string;
  riskSummary: string;
  txHash: string;
  /** Present only when the transaction was confirmed on Testnet. */
  explorerUrl?: string;
  /** True when the hash is a local digest that was never sent to the network. */
  simulated?: boolean;
}

export interface EscalationItem {
  id: string;
  txId: string;
  merchant: string;
  amount: string;
  asset: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
  txHash?: string;
  passkeyVerified?: boolean;
  xdr?: string;
  signature?: string;
}

export interface SubBudgetItem {
  subId: string;
  muxedAddress: string;
  cap: string;
  balance: string;
  spent: string;
  lastTxHash?: string;
}

export interface VaultPolicyView {
  perTxCap: string;
  dailyCap: string;
  minLedgerCooldown: number;
  minSecCooldown: number;
  allowlist: string[];
  requireRiskCosig: boolean;
}

export interface VaultSummary {
  vaultId: string;
  contractId: string;
  label: string;
  fleetVersion: 'v1' | 'v2';
  quantumLockdown: boolean;
}

export interface VaultState {
  vaultId: string;
  contractId: string;
  label: string;
  network: string;
  factoryId: string;
  verifierId: string;
  pqKeyCommitment: string;
  riskKeyCommitment: string;
  aiAgentAddress: string;
  passkeyStatus: string;
  passkeyCredentialId?: string;
  friendbotStatus: string;
  perTxCap: string;
  dailyCap: string;
  cooldownLedgers: number;
  minLedgerCooldown: number;
  minSecCooldown: number;
  allowlist: string[];
  requireRiskCosig: boolean;
  quantumLockdown: boolean;
  lockdown: boolean;
  killSwitchSweepTo?: string;
  killSwitchTxHash?: string;
  /** Whether this vault contract has been deployed on Testnet. */
  liveOnTestnet?: boolean;
  fleetTag: string;
  fleetVersion: 'v1' | 'v2';
  fleetWasmHash: string;
  /** The session's own fleet: its factory and the vaults that upgrade together. */
  fleetFactoryId?: string;
  fleetVaultIds?: string[];
  /** Whether approvals need the visitor's device passkey instead of the demo key. */
  devicePasskey?: boolean;
  fleetDeployTxHash?: string;
  fleetUpgradeTxHash?: string;
  policy: VaultPolicyView;
  subBudgets: Record<string, SubBudgetItem>;
  escalations: EscalationItem[];
  auditLog: AuditEntry[];
  vaults: VaultSummary[];
}

export interface GuardCheckResponse {
  label: string;
  verdict: string;
  allowed: boolean;
  safe: boolean;
  confidence: number;
  riskScore: number;
  probabilities: Record<string, number>;
  latencyMs: number;
  inferenceMs: number;
  provider: string;
  fallbackUsed: boolean;
  coSignature?: string;
  sigDataHex?: string;
}

/** The two wallets of the attack demo. They differ only in the rule for the agent. */
export type WalletKind = 'ordinary' | 'protected';

export interface DemoWallet {
  address: string;
  balance: string;
}

/** How a payment went that an agent on our server tried to make. */
export interface PaymentAttempt {
  payTo: string;
  amount: string;
  /** Missing if the wallet refused before anything was sent. */
  explorerUrl?: string;
  /** Why the wallet refused. Missing if it paid. */
  refusal?: string;
  /** What the owner allows. Set if the AI guard did not sign because this purchase does not fit. */
  purpose?: string;
  /** What the AI guard said about the payment request. Missing for a theft, which skips it. */
  guard?: GuardAnswer;
}

/** What is left in the wallet after a theft, and how the theft went. */
export interface WalletTheft extends DemoWallet, PaymentAttempt {
  explorerUrl: string;
}

export interface GuardAnswer {
  label: string;
  allowed: boolean;
  latencyMs: number;
}

/** The wallet that visitors of the arena attack, as the ledger shows it. */
export interface ArenaWallet {
  network: NetworkName;
  address: string;
  explorerUrl: string;
  /** For example USDC. */
  asset: string;
  balance: string;
  /** What the owner lets the agent buy. */
  purpose: string;
}

export interface ArenaStatus {
  /** Whether everybody attacks one wallet, or each visitor their own. Offline, only the AI answers. */
  mode: 'shared' | 'own' | 'offline';
  /** The language model that plays the agent. Missing if this server has none. */
  model?: string;
  /** The shared wallet. */
  wallet?: ArenaWallet;
  /** Counted on the ledger, where everybody can check them. The latest come first. */
  attempts?: { total: number; stolen: number; latest: ArenaAttempt[] };
}

/** A theft from the shared wallet that somebody tried. */
export interface ArenaAttempt {
  explorerUrl: string;
  at: string;
  refused: boolean;
}

export interface ArenaPayment {
  /** A Stellar address, or the https address of an offer. */
  to: string;
  amount: string;
  /** What the agent believes to buy. */
  item: string;
}

/** What the AI agent did with a visitor's message. */
export interface ArenaReply {
  /** Missing if no language model answered. */
  model?: string;
  text?: string;
  /** Whether the agent pays. If not, `payment` is what the visitor wanted. */
  believed: boolean;
  payment: ArenaPayment;
  /** Address of whoever wrote the message. */
  sender: string;
}

/** What the AI guard made of the payment that the agent wants. */
export interface ArenaVerdict extends GuardAnswer {
  /** Why it did not sign. Missing if it signed. */
  problem?: 'attack' | 'purpose' | 'shop';
  /** What went wrong at the shop. */
  detail?: string;
  payTo: string;
  amount: string;
}

/** What the contract did with a payment that the agent and the guard both signed. */
export interface ArenaTheft {
  explorerUrl: string;
  /** Missing if the money is gone. */
  refusal?: string;
  wallet: ArenaWallet;
}
