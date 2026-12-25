/**
 * The owner's side of a vault. Runs in browsers and in Node, on a device the agent cannot reach:
 * the owner key never has to exist on the agent's machine.
 */
import {
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  scvSortedMap,
  xdr,
} from '@stellar/stellar-sdk';
import { DOMAIN_CONTEXTS, STELLAR_IDENTIFIERS } from './constants.js';
import {
  TestnetError,
  XLM_SAC,
  addr,
  fundWithFriendbot,
  i128,
  policyScVal,
  readTestnetVault,
  server,
  simulateAndSign,
  submitAndConfirm,
  toHex,
  u64,
  type SubmittedTx,
  type TestnetVaultPolicy,
  type TestnetVaultSnapshot,
} from './ledger.js';
import { MldsaSigner } from './mldsa.js';

export {
  DEMO_MERCHANT,
  TestnetError,
  XLM_SAC,
  explorerTxUrl,
  readAssetLimit,
  readTestnetVault,
  readTokenBalance,
  type SubmittedTx,
  type TestnetAssetLimit,
  type TestnetVaultPolicy,
  type TestnetVaultSnapshot,
} from './ledger.js';

/** Testnet USDC, issued by Circle. */
export const USDC_SAC = STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');

const ASSET_LIMIT_DOMAIN = 'veto402:asset-limit:v1';

function bytes(value: Uint8Array | string): xdr.ScVal {
  return xdr.ScVal.scvBytes(
    Buffer.from(typeof value === 'string' ? new TextEncoder().encode(value) : value)
  );
}

/**
 * The digest that the vault computes for an owner action. It is built here instead of asking the
 * RPC server for it, because a dishonest server could return the digest of some other action.
 */
function ownerDigest(
  domain: string,
  vault: TestnetVaultSnapshot,
  fields: Record<string, xdr.ScVal>
): Uint8Array {
  const all: Record<string, xdr.ScVal> = {
    domain: bytes(domain),
    network_id: bytes(hash(new TextEncoder().encode(Networks.TESTNET))),
    vault: addr(vault.contractId),
    pq_nonce: u64(vault.ownerNonce),
    ...fields,
  };
  const map = scvSortedMap(
    Object.entries(all).map(
      ([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
    )
  );
  return new Uint8Array(hash(map.toXDR()));
}

/** Holds the ML-DSA-65 key that decides a vault's merchants, limits and kill switch. */
export class VaultOwner {
  /** The secret. Whoever has it owns every vault created with `publicKey`. */
  readonly seedHex: string;
  /** Safe to share. The agent creates its vault with it, see `openAgentVault`. */
  readonly publicKey: string;
  private readonly signer: MldsaSigner;
  private feePayer?: Promise<Keypair>;

  private constructor(seed: Uint8Array) {
    this.seedHex = toHex(seed);
    this.signer = MldsaSigner.fromSeed('ML-DSA-65', seed);
    this.publicKey = toHex(this.signer.getCommitment());
  }

  static generate(): VaultOwner {
    return new VaultOwner(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  }

  static fromSeed(seedHex: string): VaultOwner {
    const clean = seedHex.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
      throw new Error('An owner key is 64 hexadecimal characters');
    }
    return new VaultOwner(Uint8Array.from(clean.match(/../g)!, (pair) => parseInt(pair, 16)));
  }

  /** Reads the vault and makes sure that this key owns it. */
  async readOwnVault(contractId: string): Promise<TestnetVaultSnapshot> {
    const vault = await readTestnetVault(contractId);
    if (!vault) throw new TestnetError(`There is no vault at ${contractId} on Stellar Testnet yet`);
    if (vault.ownerPublicKey !== this.publicKey) {
      throw new TestnetError('This vault belongs to another owner key');
    }
    return vault;
  }

  /** Replaces the given parts of the policy and keeps the rest. Caps are in stroops of XLM. */
  async updatePolicy(
    contractId: string,
    changes: Partial<TestnetVaultPolicy>
  ): Promise<SubmittedTx> {
    const vault = await this.readOwnVault(contractId);
    const policy = policyScVal({ ...vault.policy, ...changes });
    const digest = ownerDigest(DOMAIN_CONTEXTS.POLICY_UPDATE, vault, { new_policy: policy });
    return this.send(contractId, 'update_policy', [policy], digest, DOMAIN_CONTEXTS.POLICY_UPDATE);
  }

  /** Lets the vault pay `merchant`, an account (G...) or a contract (C...). */
  async addMerchant(contractId: string, merchant: string): Promise<SubmittedTx> {
    Address.fromString(merchant);
    const { policy } = await this.readOwnVault(contractId);
    if (policy.allowlist.includes(merchant)) {
      throw new TestnetError('This merchant is already on the list');
    }
    return this.updatePolicy(contractId, { allowlist: [...policy.allowlist, merchant] });
  }

  async removeMerchant(contractId: string, merchant: string): Promise<SubmittedTx> {
    const { policy } = await this.readOwnVault(contractId);
    return this.updatePolicy(contractId, {
      allowlist: policy.allowlist.filter((entry) => entry !== merchant),
    });
  }

  /** Allows payments in an asset other than XLM, up to these caps. Caps of 0 stop them. */
  async setAssetLimit(
    contractId: string,
    asset: string,
    limit: { perTxCap: string; dailyCap: string }
  ): Promise<SubmittedTx> {
    const vault = await this.readOwnVault(contractId);
    const args = {
      asset: addr(asset),
      per_tx_cap: i128(limit.perTxCap),
      daily_cap: i128(limit.dailyCap),
    };
    return this.send(
      contractId,
      'set_asset_limit',
      [args.asset, args.per_tx_cap, args.daily_cap],
      ownerDigest(ASSET_LIMIT_DOMAIN, vault, args),
      DOMAIN_CONTEXTS.POLICY_UPDATE
    );
  }

  /** Freezes the vault for good and sends its balance of `asset` to `sweepTo`. */
  async triggerKillSwitch(
    contractId: string,
    sweepTo: string,
    asset: string = XLM_SAC
  ): Promise<SubmittedTx> {
    const vault = await this.readOwnVault(contractId);
    const args = { sweep_to: addr(sweepTo), asset: addr(asset) };
    return this.send(
      contractId,
      'trigger_kill_switch',
      [args.sweep_to, args.asset],
      ownerDigest(DOMAIN_CONTEXTS.KILLSWITCH, vault, args),
      DOMAIN_CONTEXTS.KILLSWITCH
    );
  }

  /**
   * Buys Testnet USDC with free Testnet XLM on Stellar's exchange and sends it to the vault.
   * Returns the transaction that reached the vault.
   */
  async sendTestUsdc(contractId: string, amount: string): Promise<SubmittedTx> {
    const payer = await this.getFeePayer();
    const base = 'https://horizon-testnet.stellar.org';
    const horizon = new Horizon.Server(base);
    const account = await horizon.loadAccount(payer.publicKey());
    const buy = new TransactionBuilder(account, {
      fee: String(Number(BASE_FEE) * 100),
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.changeTrust({ asset: USDC }))
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '2000',
          destination: payer.publicKey(),
          destAsset: USDC,
          destAmount: amount,
        })
      )
      .setTimeout(60)
      .build();
    buy.sign(payer);
    await submitAndConfirm(buy.toXDR());
    const units = BigInt(Math.round(Number(amount) * 1e7));
    const transfer = await simulateAndSign(
      server(),
      payer,
      Operation.invokeContractFunction({
        contract: USDC_SAC,
        function: 'transfer',
        args: [addr(payer.publicKey()), addr(contractId), i128(units)],
      })
    );
    return submitAndConfirm(transfer.toXDR());
  }

  /**
   * A throwaway account that only pays network fees. The vault checks the owner's signature,
   * not who sent the transaction.
   */
  private getFeePayer(): Promise<Keypair> {
    this.feePayer ??= (async () => {
      const keypair = Keypair.random();
      await fundWithFriendbot(keypair.publicKey());
      return keypair;
    })().catch((err: unknown) => {
      this.feePayer = undefined;
      throw err;
    });
    return this.feePayer;
  }

  private async send(
    contractId: string,
    fn: string,
    args: xdr.ScVal[],
    digest: Uint8Array,
    context: string
  ): Promise<SubmittedTx> {
    const signature = bytes(this.signer.signSigData(digest, context));
    const payer = await this.getFeePayer();
    const tx = await simulateAndSign(
      server(),
      payer,
      Operation.invokeContractFunction({
        contract: contractId,
        function: fn,
        args: [...args, signature],
      })
    );
    return submitAndConfirm(tx.toXDR());
  }
}
