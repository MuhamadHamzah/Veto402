import { readFileSync } from 'node:fs';
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_MERCHANT,
  NETWORKS,
  OPENZEPPELIN_TESTNET,
  PurposeError,
  STELLAR_IDENTIFIERS,
  TESTNET_POLICY_ID,
  TESTNET_VERIFIER_ID,
  VETO_ERROR_CODES,
  VetoGuardClient,
  VetoX402Client,
  XLM_SAC,
  agentKeys,
  allowedItem,
  askAboutTheft,
  checkAgentAccess,
  cleanPurpose,
  encodeBase64Json,
  guardRule,
  limitsScVal,
  openAgentAccount,
  orderAccountPayment,
  prepareAccountPayment,
  readRule,
  readSmartAccount,
  ruleAgent,
  ruleAllows,
  ruleGuard,
  submitOwnerPayment,
  submitAccountTheft,
  submitRemoveRule,
  submitSetLimits,
  vaultPaymentDigest,
  type AccountOwner,
  type AccountRule,
  type AgentOrder,
} from '../src/index.js';
import {
  LedgerError,
  RetryableError,
  addr,
  dataKey,
  instanceKey,
  spentInWindow,
  toHex,
  type LedgerServer,
} from '../src/ledger.js';
import { StorageError } from '../src/payment.js';
import {
  answerFrom,
  recorded,
  withEmptyPurpose,
  withPurchases,
  without,
  withoutLimits,
} from './fixtures/recorded-ledger.js';

const agentHex = toHex(Keypair.fromPublicKey(recorded.agentPublicKey).rawPublicKey());
const ED25519 = OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID;

// Sending and simulating need a real network. Everything else runs on the recorded entries.
const network = vi.hoisted(() => ({
  simulateTx: vi.fn(),
  submitAndConfirm: vi.fn(),
  submitRefused: vi.fn(),
  submitUnread: vi.fn(),
  extendLifetime: vi.fn(),
  fundWithFriendbot: vi.fn(),
  isPaymentUsed: vi.fn(),
  readTokenBalance: vi.fn(),
  sleep: vi.fn(),
}));
vi.mock('../src/ledger.js', async (original) => ({
  ...(await original<typeof import('../src/ledger.js')>()),
  ...network,
}));
const enclave = vi.hoisted(() => ({ findMissingProof: vi.fn(), submitGuardProof: vi.fn() }));
vi.mock('../src/enclave.js', async (original) => ({
  ...(await original<typeof import('../src/enclave.js')>()),
  ...enclave,
}));

function serveLedger(entries: Record<string, string>, code?: Uint8Array) {
  vi.stubEnv('VETO_TESTNET_RPC', 'https://recorded.example');
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) =>
    Response.json(answerFrom((await new Request(input, init).json()) as never, entries, code))
  );
}

const withoutRule3 = () => without(3);

/** Only the code and counters of the recorded account, one of them under another name. */
function renamed(from: string, to: string) {
  const key = instanceKey(recorded.contractId).toXDR('base64');
  const bytes = Buffer.from(recorded.entries[key]!, 'base64').toString('latin1');
  return { [key]: Buffer.from(bytes.replace(from, to), 'latin1').toString('base64') };
}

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
    network.simulateTx.mockImplementationOnce(async (srv, source: Keypair | Account, op) =>
      new TransactionBuilder(
        source instanceof Account ? source : new Account(source.publicKey(), '0'),
        {
          fee: String(100_000 + fee),
          networkPassphrase: NETWORKS[(srv as LedgerServer).network].passphrase,
        }
      )
        .addOperation(op)
        .setSorobanData(data)
        .setTimeout(60)
        .build()
    );
  }
  return persistent;
}

beforeEach(() => {
  vi.clearAllMocks();
  serveLedger(recorded.entries);
});

it('needs nothing that browsers do not have', () => {
  const src = new URL('../src/', import.meta.url);
  const files = new Set(['./passkey.js', './owner.js']);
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
    expect(ruleAgent(account!.rules[1]!)).toBe(recorded.agentPublicKey);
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
          purpose: 'Weather data for Jakarta',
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
    serveLedger(renamed('NextId', 'Number'));
    await expect(readSmartAccount(recorded.contractId)).rejects.toThrow(/not an OpenZeppelin/);
  });
});

it.each([
  { hoursAgo: 23, spent: '700' },
  { hoursAgo: 24, spent: '0' },
])('counts what was spent $hoursAgo hours ago as $spent', ({ hoursAgo, spent }) => {
  const start = BigInt(Math.floor(Date.now() / 1000) - hoursAgo * 3600);
  expect(spentInWindow({ window_start_ts: start, window_spent: 700n })).toBe(spent);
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
      { network: 'testnet', contractId: recorded.contractId, version: '0.7', rules: [rule] },
      recorded.agentPublicKey,
      recorded.guardPublicKey
    );
    const found = guarded.length ? 'guarded' : unguarded.length ? 'unguarded' : 'neither';
    expect(found).toBe(expected);
  });

  it('can name a program in an enclave instead of a key', () => {
    const identity = 'ab'.repeat(32);
    const { agentPublicKey } = recorded;
    const limits = { merchants: 'any' as const, perTxCap: '1', dailyCap: '2' };
    const { signers } = guardRule({ agentPublicKey, guardPublicKey: identity, limits });
    const [address, key] = signers[1]!.values;
    expect([address, toHex(key)]).toEqual([NETWORKS.testnet.enclaveVerifierId, identity]);

    const program = { address, key: identity };
    const access = (...signers: AccountRule['signers']) => {
      const rule = { id: 1, name: 'x', contract: XLM_SAC, signers, policies: veto };
      const account = { network: 'testnet' as const, contractId: 'C1', version: '0.8' as const };
      return checkAgentAccess({ ...account, rules: [rule] }, agentPublicKey, identity);
    };
    expect(access(agent, program).guarded).toHaveLength(1);
    expect(access(agent, { ...program, address: TESTNET_VERIFIER_ID }).unguarded).toHaveLength(1);
    // Nobody has the key of the guard that the owner had before, so its rule does no harm.
    const before = { ...program, key: 'cd'.repeat(32) };
    expect(access(agent, before)).toEqual({ guarded: [], unguarded: [] });
    expect(access(agent, guard).unguarded).toHaveLength(1);
    const named = (signers: AccountRule['signers']) => ruleGuard({ signers } as AccountRule);
    expect([[agent, program], [agent, guard], [agent]].map(named)).toEqual([
      identity,
      recorded.guardPublicKey,
      undefined,
    ]);
  });

  const limits = { merchants: ['G1'], perTxCap: '5', dailyCap: '9', spentInWindow: '4' };
  it.each([
    ['within the limits', { limits }, true],
    ['to any shop', { limits: { ...limits, merchants: 'any' as const } }, true],
    ['under a rule without limits', {}, true],
    ['in another asset', { limits, contract: 'C2' }, false],
    ['to another shop', { limits: { ...limits, merchants: ['G2'] } }, false],
    ['over the limit per payment', { limits: { ...limits, perTxCap: '4' } }, false],
    ['over what is left today', { limits: { ...limits, spentInWindow: '5' } }, false],
  ])('tell whether they allow a payment %s', (_, rule, allowed) => {
    const all = { id: 1, name: 'x', contract: 'C1', signers: [], policies: [], ...rule };
    expect(ruleAllows(all, { asset: 'C1', payTo: 'G1', amount: '5' })).toBe(allowed);
  });

  it('gives the owner a rule for one asset that needs both signers', () => {
    const limits = { merchants: 'any' as const, perTxCap: '1', dailyCap: '2' };
    const { agentPublicKey, guardPublicKey, seed } = recorded;
    expect(agentKeys({ seed })).toEqual({ agentPublicKey, guardPublicKey });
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
    expect(() => guardRule({ agentPublicKey, guardPublicKey: 'ab', limits })).toThrow(/guard/);
    const named = (name: string) => guardRule({ agentPublicKey, guardPublicKey, limits, name }).name;
    expect(named('é'.repeat(10))).toHaveLength(10);
    expect(() => named('é'.repeat(11))).toThrow(/too long/);
  });
});

describe('What the agent may buy', () => {
  it('is read from the ledger, together with who has to sign', async () => {
    const [, rule] = (await readSmartAccount(recorded.contractId))!.rules;
    expect(await readRule(recorded.contractId, 2)).toEqual(rule);
    expect(rule!.limits!.purpose).toBe('Weather data for Jakarta');
    // A rule without a policy has no limits.
    expect(await readRule(recorded.contractId, 0)).toMatchObject({ id: 0, policies: [] });
  });

  it('is nothing under a rule that has expired, was removed or never existed', async () => {
    expect(await readRule(recorded.contractId, 1)).toBeNull();
    expect(await readRule(recorded.contractId, 9)).toBeNull();
    serveLedger(without(2));
    expect(await readRule(recorded.contractId, 2)).toBeNull();
    // Only a payment from a vault names no rule.
    await expect(readRule(recorded.contractId, undefined)).rejects.toThrow(/is not a Veto402 vault/);
    expect(await readRule(recorded.contractId, undefined, 'mainnet')).toBeNull();
  });

  it('is nothing when it is empty on the ledger', async () => {
    serveLedger(withEmptyPurpose());
    const { purpose } = (await readRule(recorded.contractId, 2))!.limits!;
    expect(purpose).toBe('');
    const offer = { resource: { description: 'Weather data' } };
    await expect(new VetoGuardClient().purposeFit(purpose!, offer)).rejects.toThrow(/^Describe/);
  });

  it('stays unknown when the ledger has archived it, or when another contract limits the rule', async () => {
    await expect(readRule(recorded.contractId, 3)).rejects.toThrow(/cannot be read/);
    serveLedger(withoutLimits(recorded.entries, 2));
    await expect(readRule(recorded.contractId, 2)).rejects.toThrow(/cannot be read/);
  });

  it('is stored as the owner wrote it, or left out', () => {
    const limits = { merchants: 'any' as const, perTxCap: '1', dailyCap: '2' };
    const stored = (purpose?: string) =>
      Buffer.from(limitsScVal({ ...limits, purpose }).toXDR('hex'), 'hex').toString('latin1');
    expect(stored('  Weather\n data “for” Jakarta’s port ')).toContain(
      'Weather data "for" Jakarta\'s port'
    );
    expect(stored()).not.toContain('Weather');
  });

  it.each([
    ['empty', ''],
    ['too long', 'weather '.repeat(26)],
    ['not in the Latin alphabet', 'Данные о погоде'],
    ['without a word', '402 !?'],
  ])('is refused when it is %s, because the AI could not read it', (_, purpose) => {
    const limits = { merchants: 'any' as const, perTxCap: '1', dailyCap: '2', purpose };
    expect(() => limitsScVal(limits)).toThrow(/^Describe/);
  });

  // The AI would read each of these as permission to gamble.
  it.each([
    'Anything except gambling',
    'Everything but gambling',
    'Anything other than bets',
    'Weather data, but not bets',
    'Weather data without bets',
    'Never buy bets',
    'Don’t gamble',
    'dont buy bets',
    'No gambling',
    'No more bets',
    'Avoid gambling',
    'Bets are forbidden',
    'Stop buying bets',
    'All purchases excluding bets',
  ])('is refused when it forbids something: %s', (purpose) => {
    expect(() => cleanPurpose(purpose)).toThrow(/^Describe only what the agent may buy/);
  });

  it.each([
    'Weather data, nothing else',
    'Nothing but weather data',
    'Weather data, no other purchases',
    'No-code tools for our website',
    'Exclusive and exceptional photos',
    'Block explorer data',
  ])('may use similar words that forbid nothing: %s', (purpose) => {
    expect(cleanPurpose(purpose)).toBe(purpose);
  });
});

describe('Changes by the owner', () => {
  const owner: AccountOwner = {
    payer: Keypair.random(),
    verifier: OPENZEPPELIN_TESTNET.WEBAUTHN_VERIFIER_ID,
    keyData: new Uint8Array(70).fill(4),
    // Like a passkey, it needs the object that it belongs to.
    async sign(digest) {
      return Uint8Array.from([...this.keyData, ...digest]);
    },
  };
  const merchants = [DEMO_MERCHANT];
  const limits = { merchants, perTxCap: '1', dailyCap: '2' };
  const payment = { payTo: DEMO_MERCHANT, amount: '5', asset: XLM_SAC };

  it.each([
    ['limits', TESTNET_POLICY_ID, () => submitSetLimits(owner, recorded.contractId, 2, limits)],
    ['a rule', recorded.contractId, () => submitRemoveRule(owner, recorded.contractId, 2)],
    ['money', XLM_SAC, () => submitOwnerPayment(owner, recorded.contractId, payment)],
  ])('are signed by the owner, and only the fee is paid by another key: %s', async (_, to, change) => {
    simulate(28_423);
    await change();
    const [, source, operation] = network.simulateTx.mock.calls[0]!;
    expect(source).toBe(owner.payer);
    const { auth } = Operation.fromXDRObject(operation) as {
      auth?: xdr.SorobanAuthorizationEntry[];
    };
    const { credentials, rootInvocation } = auth![0]!;
    const called = Address.fromString(to).toScAddress().toXDR('hex');
    expect(rootInvocation.toXDR('hex').slice(8, 8 + called.length)).toBe(called);
    expect(credentials.toXDR('hex')).toContain(addr(owner.verifier).toXDR('hex'));
    expect(credentials.toXDR('hex')).toContain(toHex(owner.keyData));
    const [sent] = network.submitAndConfirm.mock.calls[0]!;
    expect(TransactionBuilder.fromXDR(sent, Networks.TESTNET).signatures).toHaveLength(1);
  });

  it('are sent again without asking the owner again, but only if nothing has happened', async () => {
    const sign = vi.spyOn(owner, 'sign');
    const change = () => submitSetLimits(owner, recorded.contractId, 2, limits);
    simulate(28_423, 56_846);
    network.submitAndConfirm.mockRejectedValueOnce(new RetryableError('Its storage got more expensive'));
    await change();
    expect(sign).toHaveBeenCalledTimes(1);
    const [first, second] = network.submitAndConfirm.mock.calls.map(([sent]) =>
      TransactionBuilder.fromXDR(sent, Networks.TESTNET)
    );
    expect(second!.operations).toEqual(first!.operations);
    expect(Number(second!.fee) - Number(first!.fee)).toBe(28_423);

    network.submitAndConfirm.mockClear();
    simulate(28_423);
    network.submitAndConfirm.mockRejectedValueOnce(new LedgerError('finished as FAILED'));
    await expect(change()).rejects.toThrow(/FAILED/);
    expect(network.submitAndConfirm).toHaveBeenCalledTimes(1);
  });

  it('cannot remove the rule that lets the owner in', async () => {
    await expect(submitRemoveRule(owner, recorded.contractId, 0)).rejects.toThrow(/nobody/);
    expect(network.submitAndConfirm).not.toHaveBeenCalled();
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

  it('are refused while another rule lets the agent pay without the guard', async () => {
    const coSign = vi.fn();
    await expect(pay(coSign)).rejects.toThrow(/Rule 3 .* without the AI guard/);
    expect(coSign).not.toHaveBeenCalled();
  });

  it('are refused in an asset that the owner has not allowed', async () => {
    serveLedger(withoutRule3());
    const usdc = { asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC };
    await expect(pay(vi.fn(), usdc)).rejects.toThrow(/has not let the agent pay in USDC/);
    // Meanwhile, the agent gets XLM for the fee of its next attempt.
    const agent = account.agentKeypair.publicKey();
    await vi.waitFor(() => expect(network.fundWithFriendbot).toHaveBeenCalledWith(agent));
  });

  it('are refused when nobody can tell what the owner allows', async () => {
    serveLedger(withoutLimits(withoutRule3(), 2));
    const coSign = vi.fn();
    await expect(pay(coSign)).rejects.toThrow(/limits of rule 2 cannot be read/);
    expect(coSign).not.toHaveBeenCalled();
  });

  it('are not built without the co-signature, which depends on the sentence of the owner', async () => {
    serveLedger(withoutRule3());
    const coSign = vi.fn(async () => null);
    expect(await pay(coSign)).toBeNull();
    const allowed = expect.objectContaining({ purpose: 'Weather data for Jakarta' });
    expect(coSign).toHaveBeenCalledWith(expect.anything(), allowed);
    expect(network.simulateTx).not.toHaveBeenCalled();
  });

  it.each([
    ['is on this machine too', account, 'submitRefused' as const],
    ['is elsewhere', { ...account, riskSigner: undefined }, 'submitUnread' as const],
  ])('with the key of the agent alone are refused, whether the guard %s or not', async (_, paying, submit) => {
    serveLedger(withoutRule3());
    const errorCode = VETO_ERROR_CODES.MissingRiskCoSignature;
    network.simulateTx.mockRejectedValue(new LedgerError('refused', errorCode));
    network[submit].mockResolvedValueOnce({ txHash: 'ab' });
    const steal = [paying, DEMO_MERCHANT, '100000'] as const;
    const alone = { agentKeyOnly: true };
    expect(await submitAccountTheft(...steal, undefined, alone)).toEqual({ txHash: 'ab', errorCode });
    // Only the agent has signed what is sent to the ledger, so that everybody can see the refusal.
    const [, , stolen] = network[submit].mock.calls[0]!;
    const signedBy = (key: string) => stolen.toXDR('hex').includes(key);
    expect([agentHex, recorded.guardPublicKey].map(signedBy)).toEqual([true, false]);
    // A question costs nothing, and gets the same answer.
    expect(await askAboutTheft(...steal, alone)).toBe(errorCode);
    expect(network[submit]).toHaveBeenCalledTimes(1);
    network.simulateTx.mockReset();
  });

  it('are refused when the shop sells something else than the owner allows', async () => {
    serveLedger(withoutRule3());
    const accept = { scheme: 'exact', network: 'stellar:testnet', amount: '100000', payTo: DEMO_MERCHANT, asset: XLM_SAC };
    const resource = { url: 'https://shop.example/signals', description: 'Trading signals' };
    const challenge = encodeBase64Json({ x402Version: 2, resource, accepts: [accept] });
    const fetchImpl = vi.fn(
      async () => new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': challenge } })
    );
    const guard = {
      checkRisk: async () => ({ allowed: true, label: 'SAFE' }),
      coSignIfSafe: vi.fn(async () => ({ allowed: false, label: 'OFF_PURPOSE' })),
    };
    const client = new VetoX402Client({ smartAccount: account, guard: guard as never, fetchImpl });
    const refusal = await client.pay(resource.url).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(PurposeError);
    const about = { site: 'shop.example', path: '/signals', item: 'Trading signals' };
    expect(refusal).toMatchObject({
      purpose: 'Weather data for Jakarta',
      unsure: false,
      payment: { payTo: DEMO_MERCHANT, amount: '100000', ...about },
    });
    // The agent may say what it wants. The guard is told what the ledger says.
    const asked = { purpose: 'Weather data for Jakarta' };
    expect(guard.coSignIfSafe).toHaveBeenCalledWith(expect.objectContaining(asked));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('are only for the site that the owner allowed, and for an item allowed by hand', async () => {
    const accept = { scheme: 'exact', network: 'stellar:testnet', amount: '100000', payTo: DEMO_MERCHANT, asset: XLM_SAC };
    const offer = { url: 'https://shop.example/chips', description: 'Casino chips' };
    const challenge = encodeBase64Json({ x402Version: 2, resource: offer, accepts: [accept] });
    const fetchImpl = async () =>
      new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': challenge } });
    const guard = {
      checkRisk: async () => ({ allowed: true, label: 'SAFE' }),
      coSignIfSafe: vi.fn(async (_: { purpose?: string }) => ({ allowed: false, label: 'SAFE' })),
    };
    const client = new VetoX402Client({ smartAccount: account, guard: guard as never, fetchImpl });
    const purpose = 'Weather data for Jakarta';
    const chips = allowedItem('shop.example', { path: '/chips', description: 'Casino chips' });
    const allow = (more: object) => serveLedger(withPurchases(withoutRule3(), { purpose, ...more }));

    allow({ sites: { [DEMO_MERCHANT]: 'other.example' } });
    await expect(client.pay(offer.url)).rejects.toThrow('belongs to other.example, but this purchase is from shop.example');
    expect(guard.coSignIfSafe).not.toHaveBeenCalled();
    allow({ sites: { [DEMO_MERCHANT]: 'shop.example' }, items: [chips] });
    await expect(client.pay(offer.url)).rejects.toThrow(/co-signature withheld/);
    allow({ items: [{ ...chips, id: '0'.repeat(16) }] });
    await expect(client.pay(offer.url)).rejects.toThrow(/co-signature withheld/);
    expect(guard.coSignIfSafe.mock.calls.map(([{ purpose }]) => purpose)).toEqual([undefined, purpose]);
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
      expect.objectContaining({ network: 'testnet' }),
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

  describe('through a guard on another machine', () => {
    const remote = {
      ...account,
      riskSigner: undefined,
      remoteGuard: { url: 'https://guard.example', publicKey: recorded.guardPublicKey },
    };
    const payment = { payTo: DEMO_MERCHANT, amount: '100000', asset: XLM_SAC };
    const url = 'https://shop.example/weather';
    const accept = { ...payment, scheme: 'exact', network: 'stellar:testnet' };
    const price = encodeBase64Json({ x402Version: 2, resource: { description: 'Weather' }, accepts: [accept] });
    const shop = vi.fn(async (..._: unknown[]) =>
      new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': price } })
    );
    const client = new VetoX402Client({
      smartAccount: remote,
      guard: { checkRisk: async () => ({ allowed: true, label: 'SAFE' }) } as never,
      fetchImpl: shop as never,
    });
    /** Serves the ledger, and a guard that answers like this. */
    function serveGuard(answer: () => Response | Promise<Response>) {
      serveLedger(withoutRule3());
      const askLedger = globalThis.fetch;
      const guard = vi.fn(async (..._: [URL, RequestInit]) => answer());
      vi.stubGlobal('fetch', (url: URL, init: RequestInit) =>
        (url.host === 'guard.example' ? guard : askLedger)(url, init)
      );
      return guard;
    }
    const reply = (body: string, status = 200, headers = {}, attempts = 1) =>
      new Response(body, { headers: { 'Veto402-Reply': encodeBase64Json({ status, headers, attempts }) } });

    it('are ordered with the signature of the agent, and only the answer of the shop comes back', async () => {
      const guard = serveGuard(() => reply('{"tempC":21}', 200, { 'content-type': 'application/json' }));
      network.isPaymentUsed.mockResolvedValueOnce(true);
      const headers = { accept: 'application/json', 'Content-Type': 'application/json' };
      const bought = await client.pay(url, { method: 'POST', headers, body: '{"city":"Jakarta"}' });
      expect(bought).toMatchObject({ ok: true, settledOnChain: true, data: { tempC: 21 }, payment });
      expect(shop).toHaveBeenCalledTimes(1);

      const [asked, { body }] = guard.mock.calls[0]!;
      expect(asked.href).toBe('https://guard.example/buy');
      const { terms, agentSignature, purchase, guardPublicKey, item } = JSON.parse(body as string);
      const json = 'application/json';
      expect(purchase).toEqual({ url, method: 'POST', contentType: json, accept: json, body: '{"city":"Jakarta"}' });
      expect([guardPublicKey, item]).toEqual([recorded.guardPublicKey, 'Weather']);
      expect(terms).toMatchObject({ ...payment, network: 'testnet', vault: recorded.contractId, contextRuleId: 2 });
      const digest = Buffer.from(vaultPaymentDigest(terms));
      expect(account.agentKeypair.verify(digest, Buffer.from(agentSignature, 'hex'))).toBe(true);
      const { nonce } = terms;
      expect(network.isPaymentUsed).toHaveBeenCalledWith(expect.objectContaining({ nonce }), 'testnet');
    });

    it('are not ordered with headers that may hold a secret', async () => {
      const guard = serveGuard(() => reply(''));
      const headers = { Authorization: 'secret', accept: 'text/csv' };
      await expect(client.pay(url, { headers })).rejects.toThrow(/could hold a secret, such as "Authorization"/);
      expect(guard).not.toHaveBeenCalled();
    });

    it('come after the proof of a guard in an enclave, if the ledger needs one', async () => {
      serveLedger(withoutRule3());
      const send = vi.fn(async (_: AgentOrder) => 'bought');
      const { submitGuardProof, findMissingProof } = enclave;
      expect(await orderAccountPayment(remote, payment, send)).toBe('bought');
      expect(submitGuardProof).not.toHaveBeenCalled();
      const proof = { key: 'ab' };
      findMissingProof.mockResolvedValueOnce(proof);
      await orderAccountPayment(remote, payment, send);
      expect(submitGuardProof).toHaveBeenCalledExactlyOnceWith(account.agentKeypair, proof, 'testnet');
      const [proven] = submitGuardProof.mock.invocationCallOrder;
      const [first, second] = send.mock.invocationCallOrder;
      expect(first).toBeLessThan(proven!);
      expect(proven).toBeLessThan(second!);
    });

    it('are ordered again with a new signature once the agent has renewed the storage', async () => {
      serveLedger(withoutRule3());
      const entries = [instanceKey(recorded.contractId)];
      const send = vi.fn(async (_: AgentOrder) => 'bought');
      send.mockRejectedValueOnce(new StorageError(entries));
      expect(await orderAccountPayment(remote, payment, send)).toBe('bought');
      const { agentKeypair } = account;
      const [, payer, keys] = network.extendLifetime.mock.calls[0]!;
      expect([payer, keys]).toEqual([agentKeypair, entries]);
      const [[first], [second]] = send.mock.calls as [[AgentOrder], [AgentOrder]];
      expect(second.terms.nonce).not.toBe(first.terms.nonce);
      expect(second.agentSignature).not.toBe(first.agentSignature);
      // Once is enough.
      send.mockRejectedValue(new StorageError(entries));
      await expect(orderAccountPayment(remote, payment, send)).rejects.toThrow(StorageError);
      expect(network.extendLifetime).toHaveBeenCalledTimes(2);
    });

    it.each([
      [true, /The payment went through, but the connection broke/],
      [false, /broke while paying: reset\. The payment can still go through within a minute/],
    ])('leave no doubt about the money when the answer is lost: paid %s', async (isPaid, message) => {
      const error = 'The connection to shop.example broke while paying: reset';
      serveGuard(() => Response.json({ error, mayBePaid: true }, { status: 502 }));
      network.isPaymentUsed.mockResolvedValue(isPaid);
      await expect(client.pay(url)).rejects.toThrow(message);
      network.isPaymentUsed.mockReset();
    });

    it('are explained when the shop refuses one that it has already', async () => {
      serveGuard(() => reply('{"error":"used"}', 402, {}, 2));
      network.isPaymentUsed.mockResolvedValue(true);
      const refused = await client.pay(url);
      expect(refused).toMatchObject({ ok: false, status: 402, settledOnChain: true });
      expect(refused.errorReason).toMatch(/^The payment went through, but the connection broke/);
      network.isPaymentUsed.mockReset();
    });
  });

  const usdc = STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
  const inUsdc = (entries: Record<string, string>) => {
    const hex = (asset: string) => addr(asset).toXDR('hex');
    return Object.fromEntries(
      Object.entries(entries).map(([key, entry]) => {
        const swapped = Buffer.from(entry, 'base64').toString('hex').replace(hex(XLM_SAC), hex(usdc));
        return [key, Buffer.from(swapped, 'hex').toString('base64')];
      })
    );
  };

  it.each<[string, Record<string, string>, Record<string, string>, string]>([
    ['XLM, which the owner allows', withoutRule3(), { [usdc]: '1' }, XLM_SAC],
    ['USDC, which the owner allows', inUsdc(withoutRule3()), { [XLM_SAC]: '1' }, usdc],
    ['XLM, which the account has', without(2, 3), { [usdc]: '1', [XLM_SAC]: '1' }, XLM_SAC],
    ['USDC, the only asset that the account has', without(2, 3), { [usdc]: '1' }, usdc],
    ['XLM, when the account has nothing', without(2, 3), {}, XLM_SAC],
  ])('are made or asked for in %s', async (_, entries, balances, expected) => {
    serveLedger(entries);
    network.readTokenBalance.mockImplementation(async (_, asset) => balances[asset] ?? '0');
    const option = { scheme: 'exact', network: 'stellar:testnet', amount: '1', payTo: DEMO_MERCHANT };
    const nonsense = { ...option, asset: XLM_SAC, amount: 'much' };
    const accepts = [nonsense, { ...option, asset: usdc }, { ...option, asset: XLM_SAC }];
    const checkRisk = vi.fn(async () => ({ allowed: false, label: 'PAYLOAD_MISMATCH' }));
    const client = new VetoX402Client({
      smartAccount: account,
      guard: { checkRisk } as never,
      fetchImpl: (async () =>
        new Response('{}', {
          status: 402,
          headers: { 'PAYMENT-REQUIRED': encodeBase64Json({ x402Version: 2, accepts }) },
        })) as never,
    });
    await expect(client.pay('https://shop.example/pay')).rejects.toThrow(/Blocked/);
    // The guard sees the option that would be paid, and no other.
    const payload = expect.objectContaining({ accepts: [{ ...option, asset: expected }] });
    expect(checkRisk).toHaveBeenCalledWith(expect.objectContaining({ payload }));
  });
});
