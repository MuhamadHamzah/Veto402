import { readFileSync } from 'node:fs';
import {
  Account,
  Keypair,
  Networks,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_MERCHANT,
  OPENZEPPELIN_TESTNET,
  STELLAR_IDENTIFIERS,
  TESTNET_POLICY_ID,
  TESTNET_VERIFIER_ID,
  VetoX402Client,
  XLM_SAC,
  checkAgentAccess,
  encodeBase64Json,
  guardRule,
  openAgentAccount,
  prepareAccountPayment,
  readSmartAccount,
  vaultPaymentDigest,
  type AccountRule,
} from '../src/index.js';
import { addr, dataKey, instanceKey, toHex } from '../src/ledger.js';
import { answerFrom, recorded } from './fixtures/recorded-ledger.js';

const agentHex = toHex(Keypair.fromPublicKey(recorded.agentPublicKey).rawPublicKey());
const ED25519 = OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID;

// Sending and simulating need a real network. Everything else runs on the recorded entries.
const network = vi.hoisted(() => ({
  simulateTx: vi.fn(),
  extendLifetime: vi.fn(),
  fundWithFriendbot: vi.fn(),
}));
vi.mock('../src/ledger.js', async (original) => ({
  ...(await original<typeof import('../src/ledger.js')>()),
  ...network,
}));

const ruleKey = (id: number) =>
  dataKey(
    recorded.contractId,
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('ContextRuleData'), xdr.ScVal.scvU32(id)])
  ).toXDR('base64');

function serveLedger(entries: Record<string, string>, code?: Uint8Array) {
  vi.stubEnv('VETO_TESTNET_RPC', 'https://recorded.example');
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) =>
    Response.json(answerFrom((await new Request(input, init).json()) as never, entries, code))
  );
}

const withoutRule3 = () => {
  const { [ruleKey(3)]: _, ...entries } = recorded.entries;
  return entries;
};

beforeEach(() => {
  vi.clearAllMocks();
  serveLedger(recorded.entries);
});

it('needs nothing that browsers do not have', () => {
  const src = new URL('../src/', import.meta.url);
  const files = new Set(['./smart-account.js', './owner.js']);
  // A set also visits what is added to it on the way.
  for (const file of files) {
    const source = readFileSync(new URL(file.replace('.js', '.ts'), src), 'utf8');
    expect(source, file).not.toMatch(/\bBuffer\b|from 'node:/);
    for (const [, imported] of source.matchAll(/from '(\.\/.+)'/g)) files.add(imported!);
  }
  expect(files.size).toBeGreaterThan(5);
});

describe('Reading an OpenZeppelin smart account', () => {
  it('returns the rules that are still valid, with the limits of the Veto402 policy', async () => {
    const agent = { address: ED25519, key: agentHex };
    const guard = { address: TESTNET_VERIFIER_ID, key: recorded.guardPublicKey };
    const account = await readSmartAccount(recorded.contractId);
    expect(account).toMatchObject({ contractId: recorded.contractId, version: '0.7' });
    expect(account!.rules[0]).toMatchObject({ id: 0, contract: null, policies: [] });
    expect(account!.rules.slice(1)).toEqual([
      {
        id: 2,
        name: 'Veto402 agent',
        contract: XLM_SAC,
        signers: [agent, guard],
        policies: [TESTNET_POLICY_ID],
        limits: {
          merchants: [DEMO_MERCHANT],
          perTxCap: '10000000',
          dailyCap: '50000000',
          spentInWindow: '0',
        },
      },
      {
        id: 3,
        name: 'one of two',
        contract: XLM_SAC,
        signers: [agent, guard],
        policies: [expect.not.stringContaining(TESTNET_POLICY_ID)],
      },
    ]);
  });

  it('recognizes version 0.8 by its code', async () => {
    vi.resetModules();
    const { readSmartAccount: read } = await import('../src/smart-account.js');
    serveLedger(recorded.entries, Buffer.from('...CreateContractExternalRef...'));
    expect((await read(recorded.contractId))!.version).toBe('0.8');
  });

  it('returns null without a contract, and refuses other contracts', async () => {
    serveLedger({});
    expect(await readSmartAccount(recorded.contractId)).toBeNull();
    const instance = instanceKey(recorded.contractId).toXDR('base64');
    const other = Buffer.from(recorded.entries[instance]!, 'base64').toString('latin1');
    const renamed = Buffer.from(other.replace('NextId', 'Number'), 'latin1').toString('base64');
    serveLedger({ [instance]: renamed });
    await expect(readSmartAccount(recorded.contractId)).rejects.toThrow(/not an OpenZeppelin/);
  });
});

describe('Rules for an agent', () => {
  const agent = { address: ED25519, key: agentHex };
  const guard = { address: TESTNET_VERIFIER_ID, key: recorded.guardPublicKey };
  const veto = [TESTNET_POLICY_ID];
  const other = ['CB3FATQKCIRIQOCYRUPCQ2KREQ7T4RPKS7EAEOZWPEPUKWEDRVROBCEG'];

  it.each<[string, AccountRule['signers'], string[], 'guarded' | 'unguarded' | 'neither']>([
    ['the agent and the guard, with our policy', [agent, guard], veto, 'guarded'],
    ['the agent and the guard, without a policy', [agent, guard], [], 'guarded'],
    ['another policy, which may not ask for the guard', [agent, guard], other, 'unguarded'],
    ['the agent alone', [agent], [], 'unguarded'],
    ['the agent as a Stellar account', [{ address: recorded.agentPublicKey }], [], 'unguarded'],
    ['the guard key at another verifier', [agent, { ...guard, address: ED25519 }], [], 'unguarded'],
    ['another guard', [agent, { ...guard, key: `01${'0'.repeat(64)}` }], veto, 'unguarded'],
    ['somebody else', [guard], [], 'neither'],
  ])('%s: %#', (_, signers, policies, expected) => {
    const rule = { id: 1, name: 'x', contract: XLM_SAC, signers, policies };
    const { guarded, unguarded } = checkAgentAccess(
      { contractId: recorded.contractId, version: '0.7', rules: [rule] },
      recorded.agentPublicKey,
      recorded.guardPublicKey
    );
    const found = guarded.length ? 'guarded' : unguarded.length ? 'unguarded' : 'neither';
    expect(found).toBe(expected);
  });

  it('gives the owner a rule for one asset that needs both signers', () => {
    const limits = { merchants: 'any' as const, perTxCap: '1', dailyCap: '2' };
    const { agentPublicKey, guardPublicKey } = recorded;
    const rule = guardRule({ agentPublicKey, guardPublicKey, limits });
    expect(rule.contextType.values).toEqual([XLM_SAC]);
    expect(rule.signers.map(({ values: [address, key] }) => [address, toHex(key)])).toEqual(
      [
        [ED25519, agentHex],
        [TESTNET_VERIFIER_ID, guardPublicKey],
      ]
    );
    expect([...rule.policies.keys()]).toEqual([TESTNET_POLICY_ID]);
    expect(rule.name.length).toBeLessThanOrEqual(20);
    expect(() => guardRule({ agentPublicKey, guardPublicKey: agentHex, limits })).toThrow(/guard/);
  });
});

describe('Payments from a smart account', () => {
  // Signatures that accounts of each version accepted on Testnet, see the transactions.
  it.each([
    {
      transaction: 'e0370babafaf20b170275c9792b2cafd6cd08cc71b125e85b03b6f4ea03d2dd7',
      signer: 'GDMNUYX7TM2T7CWIYT6K4U53TJ7WRNCBPQKCPZRLJVF37RKFKZR73YLJ',
      signature:
        'a81a27c19f50e575734d64929a196edfb851eee9bc0f6c575a79ba0e71f445fd250f55a393d12b4e4b280f4bc8668df21b84cc37e47ee68377bd36531376e60d',
      vault: 'CAEFUNEZ6OOQUZVGAE3TWXZY555KH7COGYNPGAD4RFLSDOSZE6LEVUAO',
      payTo: 'GDOY356ZGGUFX3JOWD4FXFFKVLRTVXE73DHBNGNL6YF5UX7PLBXT7N5Y',
      amount: '50000000',
      nonce: '8782477533964175896',
      signatureExpirationLedger: 6455601,
      accountVersion: '0.7' as const,
    },
    {
      transaction: '84ef4d36bff0579f95d4fe8c12889a4c4b62a46f0d0e1db564abc1a3bb867f16',
      signer: 'GAM2M2BBI7Y6WGEJCCZ5JDX7TA6ESQDD6ECLBWYGZSSJXWPTDRSOO7FD',
      signature:
        '9118793d4b204e154f33a6d4755086521de9682c5071deb8321bddf9dcf1acd1bcbf5f3b87eb4f4ce3b17431726ef5a68f54ff03fc1d489cc79312aaaaae3208',
      vault: 'CC3AMYU7BIQV772N3LTW56ZTTIL3CRIRX37LTBBZHB7NS7BDQCFUV54Z',
      payTo: DEMO_MERCHANT,
      amount: '100000',
      nonce: '851065693720781543',
      signatureExpirationLedger: 6455598,
      accountVersion: '0.8' as const,
    },
  ])('sign what version $accountVersion checks', ({ signer, signature, ...payment }) => {
    const accepts = (over: object) =>
      Keypair.fromPublicKey(signer).verify(
        Buffer.from(vaultPaymentDigest({ asset: XLM_SAC, contextRuleId: 1, ...payment, ...over })),
        Buffer.from(signature, 'hex')
      );
    expect(accepts({})).toBe(true);
    expect(accepts({ contextRuleId: 2 })).toBe(false);
    expect(accepts({ accountVersion: payment.accountVersion === '0.7' ? '0.8' : '0.7' })).toBe(
      false
    );
  });

  const account = openAgentAccount({ contractId: recorded.contractId, seed: recorded.seed });
  const sigData = new Uint8Array(4);
  const pay = (coSign: () => Promise<Uint8Array | null>, opts = {}) =>
    prepareAccountPayment(account, DEMO_MERCHANT, '100000', coSign, opts);

  /** Simulation results with these resource fees, one after the other. */
  function simulate(...fees: number[]) {
    const persistent = instanceKey(recorded.contractId);
    const nonce = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: persistent.type === 'contractData' ? persistent.contractData.contract : undefined!,
        key: addr(DEMO_MERCHANT),
        durability: xdr.ContractDataDurability.temporary,
      })
    );
    const data = new SorobanDataBuilder().setReadOnly([persistent]).setReadWrite([nonce]).build();
    for (const fee of fees) {
      network.simulateTx.mockImplementationOnce(async (_, source: Keypair, op: xdr.Operation) =>
        new TransactionBuilder(new Account(source.publicKey(), '0'), {
          fee: String(100_000 + fee),
          networkPassphrase: Networks.TESTNET,
        })
          .addOperation(op)
          .setSorobanData(data)
          .setTimeout(60)
          .build()
      );
    }
    return persistent;
  }

  it('are refused while another rule lets the agent pay without the guard', async () => {
    const coSign = vi.fn();
    await expect(pay(coSign)).rejects.toThrow(/Rule 3 .* without the AI guard/);
    expect(coSign).not.toHaveBeenCalled();
  });

  it('are refused in an asset that the owner has not allowed', async () => {
    serveLedger(withoutRule3());
    const usdc = { asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC };
    await expect(pay(vi.fn(), usdc)).rejects.toThrow(/has not let the agent pay/);
  });

  it('are not built without the co-signature', async () => {
    serveLedger(withoutRule3());
    expect(await pay(async () => null)).toBeNull();
    expect(network.simulateTx).not.toHaveBeenCalled();
  });

  it.each([
    { payer: 'a facilitator', feesSponsored: true },
    { payer: 'the agent', feesSponsored: false },
  ])('renew the storage first when $payer would pay too high a fee', async ({ feesSponsored }) => {
    serveLedger(withoutRule3());
    const coSign = vi.fn(async () => sigData);
    const persistent = simulate(522_232, 28_423);
    const paid = await pay(coSign, { feesSponsored });
    expect(network.extendLifetime).toHaveBeenCalledExactlyOnceWith(
      account.agentKeypair,
      [persistent],
      60
    );
    // The first authorization may have expired by then, so a new one is signed.
    expect(coSign).toHaveBeenCalledTimes(2);
    const tx = TransactionBuilder.fromXDR(paid!.xdr, Networks.TESTNET);
    expect(tx.fee).toBe('128423');
    // Without a facilitator, the agent signs the envelope and pays the fee.
    expect(tx.signatures).toHaveLength(feesSponsored ? 0 : 1);
  });

  it('do not renew the storage when the fee is low enough', async () => {
    serveLedger(withoutRule3());
    simulate(28_423);
    expect(await pay(async () => sigData)).not.toBeNull();
    expect(network.extendLifetime).not.toHaveBeenCalled();
  });

  it('use the option of a merchant that the owner has allowed', async () => {
    const usdc = STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
    const hex = (asset: string) => addr(asset).toXDR('hex');
    const forUsdc = Object.fromEntries(
      Object.entries(withoutRule3()).map(([key, entry]) => [
        key,
        Buffer.from(
          Buffer.from(entry, 'base64').toString('hex').replace(hex(XLM_SAC), hex(usdc)),
          'hex'
        ).toString('base64'),
      ])
    );
    let shown: { asset: string }[] = [];
    const shownFrom = async (entries: Record<string, string>) => {
      serveLedger(entries);
      const option = { scheme: 'exact', network: 'stellar:testnet', amount: '1', payTo: DEMO_MERCHANT };
      const accepts = [XLM_SAC, usdc].map((asset) => ({ ...option, asset }));
      const client = new VetoX402Client({
        smartAccount: account,
        guard: {
          checkRisk: async ({ payload }: { payload: { accepts: { asset: string }[] } }) => {
            shown = payload.accepts;
            return { allowed: false, label: 'PAYLOAD_MISMATCH' };
          },
        } as never,
        fetchImpl: (async () =>
          new Response('{}', {
            status: 402,
            headers: { 'PAYMENT-REQUIRED': encodeBase64Json({ x402Version: 2, accepts }) },
          })) as never,
      });
      await expect(client.pay('https://shop.example/pay')).rejects.toThrow(/Blocked/);
      return shown.map(({ asset }) => asset);
    };
    expect(await shownFrom(withoutRule3())).toEqual([XLM_SAC]);
    expect(await shownFrom(forUsdc)).toEqual([usdc]);
  });
});
