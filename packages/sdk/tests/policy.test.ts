import { createHash } from 'node:crypto';
import { Address, Keypair, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  DOMAIN_CONTEXTS,
  MldsaSigner,
  STELLAR_IDENTIFIERS,
  VetoPolicyClient,
  assertNotMuxed,
  buildAuthPayload,
  decodeMuxedAddress,
  encodeMuxedAddress,
  sortAuthSigners,
} from '../src/index.js';

describe('VetoPolicyClient & CAP-84 / OZ Helpers', () => {
  const client = new VetoPolicyClient({
    rpcUrl: STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL,
    network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
  });

  it('encodes and decodes 69-char W... CAP-84 MuxedAddresses and rejects invalid W... StrKeys', () => {
    const baseC = StrKey.encodeContract(
      createHash('sha256').update('muxed-base-vault').digest()
    );

    for (const subId of [0n, 101n, 0xffff_ffff_ffff_ffffn]) {
      const w = client.encodeMuxedAddress(baseC, subId);
      expect(w).toHaveLength(69);
      expect(StrKey.isValidMuxedContract(w)).toBe(true);
      expect(encodeMuxedAddress(baseC, subId)).toBe(w);

      const decoded = client.decodeMuxedAddress(w);
      expect(decoded.baseAddress).toBe(baseC);
      expect(decoded.muxId).toBe(subId);
      expect(decoded.subId).toBe(subId);
      expect(decodeMuxedAddress(w).muxId).toBe(subId);
    }

    expect(() => client.decodeMuxedAddress('W_INVALID_STRKEY')).toThrow();
  });

  it('assertNotMuxed throws TypeError on W... and M... addresses', () => {
    const raw = Buffer.alloc(32, 0x55);
    const wAddr = encodeMuxedAddress(StrKey.encodeContract(raw), 12n);
    const mAddr = StrKey.encodeMed25519PublicKey(
      Buffer.concat([raw, Buffer.alloc(8, 3)])
    );

    expect(() => assertNotMuxed(wAddr)).toThrow(TypeError);
    expect(() => assertNotMuxed(mAddr)).toThrow(TypeError);
    expect(() => client.assertNotMuxed(StrKey.encodeContract(raw))).not.toThrow();
  });

  it('rejects C... and muxed addresses in createDelegatedSigner', () => {
    const gAddr = Keypair.random().publicKey();
    const cAddr = StrKey.encodeContract(Buffer.alloc(32, 0x77));
    const wAddr = encodeMuxedAddress(cAddr, 1n);

    expect(client.createDelegatedSigner(gAddr).address).toBe(gAddr);
    expect(() => client.createDelegatedSigner(cAddr)).toThrow();
    expect(() => client.createDelegatedSigner(wAddr)).toThrow();
  });

  it('sorts signers in canonical Soroban compareScVal order and builds AuthPayload', () => {
    const addrHighC = StrKey.encodeContract(Buffer.alloc(32, 0xaa));
    const addrLowC = StrKey.encodeContract(Buffer.alloc(32, 0x11));
    const addrG = Keypair.random().publicKey();

    const signer44 = MldsaSigner.generate('ML-DSA-44');
    const digest = new Uint8Array(32).fill(0x7e);
    const sigData = signer44.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK);

    const sorted = sortAuthSigners([
      { address: addrHighC, sigData },
      { address: addrG, sigData },
      { address: addrLowC, sigData },
    ]);
    expect(sorted).toHaveLength(3);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const aXdr = Address.fromString(sorted[i]!.address).toScVal().toXdr();
      const bXdr = Address.fromString(sorted[i + 1]!.address).toScVal().toXdr();
      expect(Buffer.compare(Buffer.from(aXdr), Buffer.from(bXdr))).toBeLessThanOrEqual(0);
    }

    const payload = buildAuthPayload(digest, [
      { address: addrHighC, sigData },
      { address: addrG, sigData },
    ]);
    expect(payload.signers[0]!.address).toBe(addrG);
    expect(typeof payload.xdr).toBe('string');

    const preimage = client.buildAuthDigestPreimage({
      nonce: 1n,
      signatureExpirationLedger: 500_000,
      invocations: [],
    });
    expect(preimage).toBeInstanceOf(Uint8Array);
    expect(preimage.length).toBeGreaterThan(32);
  });

  it('builds deploy_vault (with optional deployer) and M1 Advisory #4 smart-account 2-context auth', () => {
    const factoryId = StrKey.encodeContract(Buffer.alloc(32, 0x61));
    const vaultId = StrKey.encodeContract(Buffer.alloc(32, 0x62));

    const deployInv = client.buildDeployVaultInvocation({
      factoryId,
      salt: Buffer.alloc(32, 0x07),
      tag: 'veto-vault',
    });
    expect(deployInv.fnName).toBe('deploy_vault');
    expect(deployInv.meta?.deployer).not.toBe(factoryId);

    const rootSigner = MldsaSigner.generate('ML-DSA-65');
    const smartAuth = client.buildDeployVaultAuthForSmartAccount({
      vaultId,
      factoryId,
      salt: Buffer.alloc(32, 0x08),
      tag: 'veto-vault',
      pqSigner: rootSigner,
    });
    expect(smartAuth.contextRuleIds).toHaveLength(2);
    expect(smartAuth.domainContext).toBe(DOMAIN_CONTEXTS.POLICY_UPDATE);
    expect(smartAuth.sigData).toBeInstanceOf(Uint8Array);

    expect(() =>
      client.buildDeployVaultAuthForSmartAccount({
        vaultId,
        factoryId,
        salt: Buffer.alloc(32, 0x08),
        tag: 'veto-vault',
        contextRuleIds: [0],
      })
    ).toThrow();
  });

  it('builds get_policy, escalation, upgrade_fleet, killswitch, deposit_sub_budget, and transfer XDR', () => {
    const vaultId = StrKey.encodeContract(Buffer.alloc(32, 0x33));
    const factoryId = StrKey.encodeContract(Buffer.alloc(32, 0x34));
    const sweepTo = StrKey.encodeContract(Buffer.alloc(32, 0x55));

    expect(client.buildGetPolicyInvocation({ vaultId }).fnName).toBe('get_policy');
    expect(
      client.buildProposeEscalationInvocation({
        vaultId,
        merchant: sweepTo,
        amount: 25_000_000n,
      }).fnName
    ).toBe('propose_escalation');
    expect(
      client.buildApproveEscalationInvocation({ vaultId, txId: 1n }).fnName
    ).toBe('approve_escalation');
    expect(
      client.buildUpgradeFleetInvocation({
        factoryId,
        tag: 'veto-vault',
        newWasmHash: Buffer.alloc(32, 0xab),
      }).fnName
    ).toBe('upgrade_fleet');

    const root87 = MldsaSigner.generate('ML-DSA-87');
    const digest = new Uint8Array(32).fill(0x22);
    const ksSigData = root87.signSigData(digest, DOMAIN_CONTEXTS.KILLSWITCH);
    const ksInv = client.buildTriggerKillSwitchInvocation({
      vaultId,
      sweepTo,
      context: DOMAIN_CONTEXTS.KILLSWITCH,
      sigData: ksSigData,
    });
    expect(ksInv.context).toBe(DOMAIN_CONTEXTS.KILLSWITCH);

    // Rejects Tier 0 ML-DSA-44 on kill-switch
    const tier0 = MldsaSigner.generate('ML-DSA-44');
    expect(() =>
      client.buildTriggerKillSwitchInvocation({
        vaultId,
        sweepTo,
        sigData: tier0.signSigData(digest, DOMAIN_CONTEXTS.KILLSWITCH),
      })
    ).toThrow();

    const wAddr = client.encodeMuxedAddress(vaultId, 101n);
    const depXdr = client.buildDepositSubBudgetTx({
      from: Keypair.random().publicKey(),
      toMuxed: wAddr,
      asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
      amount: '500000',
    });
    expect(xdr.TransactionEnvelope.fromXDR(depXdr, 'base64')).toBeDefined();

    const txXdr = client.buildTransferXdr({
      payTo: sweepTo,
      amount: '100000',
      asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
      feeStroops: 120_000,
      riskSigner: tier0,
    });
    expect(xdr.TransactionEnvelope.fromXDR(txXdr, 'base64')).toBeDefined();
  });

  it('rejects Tier 0 transfer on quantum_lockdown=true and validates policy caps/cooldowns', () => {
    const vaultId = StrKey.encodeContract(Buffer.alloc(32, 0x11));
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 0x22));

    expect(() =>
      client.buildTier0Transfer({
        vaultId,
        merchant,
        amount: 100n,
        policyState: { quantum_lockdown: true },
      })
    ).toThrow(/lockdown/i);

    expect(() =>
      client.buildTier0Transfer({
        vaultId,
        merchant,
        amount: 100n,
        policyConfig: {
          perTxCap: 500n,
          dailyCap: 1000n,
          minLedgerCooldown: 2,
          minSecCooldown: 5,
        },
        policyState: { lastSpendLedger: 100, lastSpendTimestamp: 1000 },
        currentLedger: 103,
        currentTimestamp: 1000, // CAP-88 delta_t == 0s must still block!
      })
    ).toThrow(/cooldown/i);

    expect(() => client.validatePolicyConfig({ perTxCap: 0n, dailyCap: 100n })).toThrow();
    expect(() => client.validatePolicyConfig({ perTxCap: -1n, dailyCap: 100n })).toThrow();
    expect(() => client.validatePolicyConfig({ perTxCap: 200n, dailyCap: 100n })).toThrow();
  });
});
