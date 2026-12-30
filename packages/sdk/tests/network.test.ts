import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_MERCHANT,
  NETWORKS,
  RetryableError,
  VetoX402Client,
  agentKeys,
  buyUsdc,
  checkAgentAccess,
  deriveContractId,
  encodeBase64Json,
  guardRule,
  keypairOwner,
  networkById,
  openAgentAccount,
  parseTransferEnvelope,
  prepareAccountPayment,
  quoteUsdc,
  readRule,
  readSmartAccount,
  readSpendableXlm,
  submitOwnerPayment,
  vaultPaymentDigest,
  type NetworkName,
} from '../src/index.js';
import { addr, i128, isPaymentUsed, server, submitAndConfirm, toHex } from '../src/ledger.js';
import { answerFrom, onMainnet, recorded, without } from './fixtures/recorded-ledger.js';

const { testnet, mainnet } = NETWORKS;
const HOSTS: Record<string, NetworkName> = { 'testnet.example': 'testnet', 'mainnet.example': 'mainnet' };

const asked: NetworkName[] = [];
/** Each network has its own ledger. `asked` remembers whose servers were used. */
function serve(ledgers: Partial<Record<NetworkName, Record<string, string>>>) {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const network = HOSTS[new URL(request.url).host];
    if (!network) throw new Error(`Nobody should ask ${request.url}`);
    asked.push(network);
    return Response.json(answerFrom((await request.json()) as never, ledgers[network] ?? {}));
  });
}

beforeEach(() => {
  asked.length = 0;
  vi.stubEnv('VETO_TESTNET_RPC', 'https://testnet.example');
  vi.stubEnv('VETO_MAINNET_RPC', 'https://mainnet.example');
  serve({ mainnet: onMainnet(without(3)) });
});

describe('The two networks', () => {
  it.each(Object.entries(NETWORKS))('%s has the right assets and real contracts', (_, network) => {
    expect(network.xlm).toBe(Asset.native().contractId(network.passphrase));
    expect(network.usdc).toBe(new Asset('USDC', network.usdcIssuer).contractId(network.passphrase));
    const contracts = [
      network.policyId,
      network.guardVerifierId,
      network.ed25519VerifierId,
      network.webauthnVerifierId,
    ];
    expect(contracts.every(StrKey.isValidContract)).toBe(true);
    expect(new Set(contracts).size).toBe(4);
  });

  it('share no contract, and have the names that x402 uses', () => {
    const ids = (network: object) => Object.values(network).filter((id) => /^C[A-Z2-7]{55}$/.test(id));
    expect(ids(testnet).filter((id) => ids(mainnet).includes(id))).toEqual([]);
    expect(networkById('stellar:pubnet')).toBe('mainnet');
    expect(networkById('stellar:testnet')).toBe('testnet');
    expect(networkById('eip155:8453')).toBeUndefined();
  });

  it('give a key other addresses, and never accept a signature for the other one', () => {
    const { agentPublicKey } = recorded;
    const salt = new Uint8Array(32);
    const address = (network?: NetworkName) => deriveContractId(agentPublicKey, salt, network);
    expect(address('mainnet')).not.toBe(address('testnet'));
    expect(address()).toBe(address('testnet'));
    const terms = {
      vault: recorded.contractId,
      asset: mainnet.usdc,
      payTo: DEMO_MERCHANT,
      amount: '1',
      nonce: '1',
      signatureExpirationLedger: 1,
    };
    const digest = (network?: NetworkName) => toHex(vaultPaymentDigest({ ...terms, network }));
    expect(digest('mainnet')).not.toBe(digest('testnet'));
    expect(digest()).toBe(digest('testnet'));
  });

  it('are asked through their own servers', () => {
    vi.stubEnv('VETO_MAINNET_RPC', 'https://a.example, https://b.example/');
    expect(server('mainnet').serverURL.toString()).toContain('a.example');
    expect(server('testnet').serverURL.toString()).toContain('testnet.example');
    vi.stubEnv('VETO_MAINNET_RPC', '');
    expect(server('mainnet').serverURL.toString()).toContain(new URL(mainnet.rpcUrls[0]!).host);
  });
});

describe('A smart account on Mainnet', () => {
  const { contractId, seed, agentPublicKey, guardPublicKey } = recorded;
  const account = openAgentAccount({ contractId, seed, network: 'mainnet' });
  const sponsored = { feesSponsored: true };

  it('is read from Mainnet, with the limits of the policy there', async () => {
    const snapshot = (await readSmartAccount(contractId, 'mainnet'))!;
    const { guarded, unguarded } = checkAgentAccess(snapshot, agentPublicKey, guardPublicKey);
    expect(guarded).toMatchObject([
      { id: 2, contract: mainnet.xlm, limits: { purpose: 'Weather data for Jakarta' } },
    ]);
    expect(unguarded).toEqual([]);
    expect(await readRule(contractId, 2, 'mainnet')).toEqual(guarded[0]);
    expect(new Set(asked)).toEqual(new Set(['mainnet']));
    // On Testnet, there is nothing at this address.
    expect(await readSmartAccount(contractId)).toBeNull();
  });

  it('does not trust the contracts of Testnet', async () => {
    const snapshot = (await readSmartAccount(contractId, 'mainnet'))!;
    const testnetRule = { ...snapshot, network: 'testnet' as const };
    expect(checkAgentAccess(testnetRule, agentPublicKey, guardPublicKey).guarded).toEqual([]);
  });

  it('pays without a Stellar account of the agent if the shop sponsors the fee', async () => {
    const simulate = vi.fn(async (tx) => {
      throw new Error(`simulated ${tx.source} ${tx.networkPassphrase}`);
    });
    vi.spyOn(server('mainnet').constructor.prototype, 'simulateTransaction').mockImplementation(simulate);
    const coSign = vi.fn(async () => new Uint8Array(4));
    const paying = prepareAccountPayment(account, DEMO_MERCHANT, '100000', coSign, sponsored);
    await expect(paying).rejects.toThrow(`simulated ${agentPublicKey} ${Networks.PUBLIC}`);
    const [digest, allowed] = coSign.mock.calls[0] as never as [Uint8Array, object];
    expect(allowed).toMatchObject({ purpose: 'Weather data for Jakarta' });
    // Both signatures are only good on Mainnet.
    const [tx] = simulate.mock.calls[0]!;
    const { credentials } = tx.operations[0].auth[0];
    const { nonce, signatureExpirationLedger } = credentials.address;
    const payment = { payTo: DEMO_MERCHANT, asset: mainnet.xlm, amount: '100000' };
    const rule = { vault: contractId, contextRuleId: 2, accountVersion: '0.7' as const };
    const terms = { ...payment, ...rule, nonce: String(nonce), signatureExpirationLedger };
    expect(toHex(digest)).toBe(toHex(vaultPaymentDigest({ ...terms, network: 'mainnet' })));
    expect(new Set(asked)).toEqual(new Set(['mainnet']));
    vi.restoreAllMocks();
  });

  it('tells whether a payment was used up, from what the ledger keeps about it', async () => {
    // Recorded on Testnet after the payment 9aad116ae889e59a37d6c83d82a3725ff422b30aac5400707401790c91cf7d5f.
    const from = 'CBQIGBBVCC4LKDRDJGPI26HCCG7Y3RYNK24TV7RQD3J2XWOK4GEMDTM6';
    const nonce = '4177079218085301892';
    serve({
      testnet: {
        'AAAABgAAAAFggwQ1ELi1DiNJno144hG/jccNVrk6/jAe06vZyuGIwQAAABU59/dq8KQOhAAAAAA=':
          'AAAABgAAAAAAAAABYIMENRC4tQ4jSZ6NeOIRv43HDVa5Ov4wHtOr2crhiMEAAAAVOff3avCkDoQAAAAAAAAAAQ==',
      },
    });
    expect(await isPaymentUsed({ from, nonce }, 'testnet')).toBe(true);
    expect(await isPaymentUsed({ from, nonce }, 'mainnet')).toBe(false);
    expect(await isPaymentUsed({ from, nonce: '1' }, 'testnet')).toBe(false);
    expect(await isPaymentUsed({ from: contractId, nonce }, 'testnet')).toBe(false);
  });

  it('says so when the agent has no XLM for the fee, because nobody gives it any', async () => {
    const coSign = vi.fn();
    await expect(prepareAccountPayment(account, DEMO_MERCHANT, '1', coSign)).rejects.toThrow(
      new RegExp(`${agentPublicKey} has no XLM for the network fee on Stellar Mainnet`)
    );
    expect(coSign).not.toHaveBeenCalled();
    expect(new Set(asked)).toEqual(new Set(['mainnet']));
  });

  const option = (network: NetworkName, asset: 'xlm' | 'usdc' = 'xlm') => ({
    scheme: 'exact',
    network: NETWORKS[network].id,
    amount: '100000',
    asset: NETWORKS[network][asset],
    payTo: DEMO_MERCHANT,
  });
  const shop = (...accepts: object[]) => async () =>
    new Response('{}', {
      status: 402,
      headers: { 'PAYMENT-REQUIRED': encodeBase64Json({ x402Version: 2, accepts }) },
    });

  it.each<[NetworkName, NetworkName]>([
    ['mainnet', 'testnet'],
    ['testnet', 'mainnet'],
  ])('chooses the offer on %s, and never pays one on %s', async (own, other) => {
    serve({ mainnet: onMainnet(without(3)), testnet: without(3) });
    const checkRisk = vi.fn(async () => ({ allowed: false, label: 'PAYLOAD_MISMATCH' }));
    const buyFrom = (fetchImpl: () => Promise<Response>) =>
      new VetoX402Client({
        smartAccount: openAgentAccount({ contractId, seed, network: own }),
        guard: { checkRisk } as never,
        fetchImpl,
      }).pay('https://shop.example/pay');
    await expect(buyFrom(shop(option(other), option(own)))).rejects.toThrow(/Blocked/);
    const payload = expect.objectContaining({ accepts: [option(own)] });
    expect(checkRisk).toHaveBeenCalledWith(expect.objectContaining({ payload }));
    await expect(buyFrom(shop(option(other)))).rejects.toThrow(/Unsupported x402 network/);
    expect(asked).not.toContain(other);
  });

  it('tells the guard which asset the shop wants, in words', async () => {
    const intents: string[] = [];
    const checkRisk = async ({ intent }: { intent: string }) => {
      intents.push(intent);
      return { allowed: false, label: 'PAYLOAD_MISMATCH' };
    };
    for (const asset of ['xlm', 'usdc'] as const) {
      const client = new VetoX402Client({
        smartAccount: account,
        guard: { checkRisk } as never,
        fetchImpl: shop(option('mainnet', asset)),
      });
      await expect(client.pay('https://shop.example/pay')).rejects.toThrow(/Blocked/);
    }
    expect(intents[0]).toMatch(/^Pay 0\.01 XLM .* on stellar:pubnet/);
    expect(intents[1]).toMatch(/^Pay \$0\.01 USDC .* on stellar:pubnet/);
  });

  it('is owned on one network at a time', async () => {
    const keypair = Keypair.random();
    const payment = { payTo: DEMO_MERCHANT, asset: mainnet.usdc, amount: '1' };
    serve({});
    const pay = (owner: Parameters<typeof submitOwnerPayment>[0]) =>
      submitOwnerPayment(owner, contractId, payment);
    await expect(pay(keypairOwner(keypair, 'mainnet'))).rejects.toThrow(/on Stellar Mainnet/);
    await expect(pay(keypair)).rejects.toThrow(/on Stellar Testnet/);
    expect(asked).toEqual(['mainnet', 'testnet']);
  });

  it('gets rules with the contracts of Mainnet', () => {
    const limits = { merchants: 'any' as const, perTxCap: '1', dailyCap: '2' };
    const rule = guardRule({ ...agentKeys({ seed }), limits, network: 'mainnet' });
    expect(rule.contextType.values).toEqual([mainnet.xlm]);
    expect(rule.signers.map(({ values: [verifier] }) => verifier)).toEqual([
      mainnet.ed25519VerifierId,
      mainnet.guardVerifierId,
    ]);
    expect([...rule.policies.keys()]).toEqual([mainnet.policyId]);
  });
});

describe('Money on Mainnet', () => {
  /** The exchange of Stellar offers this for the XLM. */
  const exchange = (...records: object[]) =>
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toMatch(/^https:\/\/horizon\.stellar\.org\/paths\/strict-send\?/);
      const query = new URL(url).searchParams;
      expect(query.get('source_amount')).toBe('7.5000001');
      expect(query.get('destination_assets')).toBe(`USDC:${mainnet.usdcIssuer}`);
      return Response.json({ _embedded: { records } });
    });

  it('is quoted in USDC, without a detour through other assets', async () => {
    exchange(
      { destination_amount: '0.9000000', path: [{ asset_code: 'ODD' }] },
      { destination_amount: '0.8234567', path: [] }
    );
    expect(await quoteUsdc('75000001', 'mainnet')).toBe('8234567');
    exchange({ destination_amount: '0.9000000', path: [{ asset_code: 'ODD' }] });
    await expect(quoteUsdc('75000001', 'mainnet')).rejects.toThrow(/Nobody on the exchange/);
  });

  // An account that holds USDC too, as the ledger returned it. It has 9998.8725031 XLM.
  const holder = 'GBHNOWCPN2TPMBM5CIO7MLGCOSMCXGHTIOYUHU7FPS4YM43CNPFJU6UK';
  const holderEntry = {
    'AAAAAAAAAABO11hPbqb2BZ0SHfYswnSYK5jzQ7FD0+V8uYZzYmvKmg==':
      'AAAAAAAAAABO11hPbqb2BZ0SHfYswnSYK5jzQ7FD0+V8uYZzYmvKmgAAABdHyt0nAGMCYQAAAAkAAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAADAAAAAABjAxgAAAAAazJxZQ==',
  };

  it('can leave an account, except for what the network locks up', async () => {
    serve({ mainnet: holderEntry });
    expect(await readSpendableXlm(holder, 'mainnet')).toBe('99973725031');
    expect(await readSpendableXlm(holder, 'testnet')).toBeNull();
    expect(await readSpendableXlm(recorded.contractId, 'mainnet')).toBeNull();
  });

  it('is exchanged on Mainnet only, for no less than the owner accepts', async () => {
    const payer = Keypair.random();
    const sent: string[] = [];
    const prototype = server('mainnet').constructor.prototype;
    vi.spyOn(prototype, 'getAccount').mockImplementation(async () => {
      return new Account(payer.publicKey(), '7');
    });
    vi.spyOn(prototype, 'sendTransaction').mockImplementation(async (tx) => {
      sent.push((tx as { toXDR(): string }).toXDR());
      return { status: 'ERROR' } as never;
    });
    const buying = buyUsdc(payer, recorded.contractId, { xlm: '75000001', minUsdc: '8000000' }, 'mainnet');
    await expect(buying).rejects.toThrow(/Stellar Mainnet did not accept/);
    const tx = TransactionBuilder.fromXDR(sent[0]!, Networks.PUBLIC);
    expect(tx.operations).toMatchObject([
      { type: 'changeTrust' },
      { type: 'pathPaymentStrictSend', sendAmount: '7.5000001', destMin: '0.8000000' },
    ]);
    expect(tx.operations[1]).toMatchObject({
      destination: payer.publicKey(),
      destAsset: { code: 'USDC', issuer: mainnet.usdcIssuer },
    });
    vi.restoreAllMocks();
  });
});

describe('A transaction with real money', () => {
  const now = Date.UTC(2026, 11, 29) / 1000;
  const signed = () => {
    const payer = Keypair.random();
    const builder = { fee: '100', networkPassphrase: Networks.PUBLIC, timebounds: { minTime: 0, maxTime: now } };
    const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), builder)
      .addOperation(Operation.bumpSequence({ bumpTo: '5' }))
      .build();
    tx.sign(payer);
    return tx;
  };
  /** The number of the last transaction of the payer, and the first ledger that knows it. */
  let account = { seqNum: 1n, latestLedger: 7 };
  beforeEach(() => {
    account = { seqNum: 1n, latestLedger: 7 };
  });
  /** Sends one transaction, and lets the ledger answer like this, second by second. */
  async function send(...answers: (object | Error)[]) {
    vi.useFakeTimers();
    const prototype = server('mainnet').constructor.prototype;
    const tx = signed();
    const hash = toHex(tx.hash());
    vi.spyOn(prototype, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash } as never);
    vi.spyOn(prototype, 'getLedgerEntries').mockImplementation(async () => {
      const { seqNum, latestLedger } = account;
      return { latestLedger, entries: [{ val: { type: 'account', account: { seqNum } } }] } as never;
    });
    const asked = vi.spyOn(prototype, 'getTransaction').mockImplementation(async () => {
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) throw answer;
      return answer as never;
    });
    const result = submitAndConfirm(tx.toXDR(), 'SUCCESS', 'mainnet').catch((err) => err);
    await vi.advanceTimersByTimeAsync(100_000);
    vi.useRealTimers();
    vi.restoreAllMocks();
    return { result: await result, hash, seconds: asked.mock.calls.length };
  }
  const missing = (latestLedgerCloseTime: number, latestLedger = 6) => ({
    status: 'NOT_FOUND',
    latestLedgerCloseTime,
    latestLedger,
  });

  it('is confirmed even if a server hiccups or takes a minute', async () => {
    const slow = Array.from({ length: 50 }, (_, i) => missing(now - 60 + i));
    const { result, hash, seconds } = await send(new Error('busy'), ...slow, { status: 'SUCCESS' });
    expect(result).toMatchObject({ txHash: hash });
    expect(seconds).toBe(52);
  });

  it('is only called failed when it can no longer happen', async () => {
    const { result, seconds } = await send(missing(now - 1), missing(now), missing(now + 1));
    expect(String(result)).toMatch(/can no longer happen, so try again/);
    expect(seconds).toBe(3);
    expect(String((await send(missing(now - 1))).result)).toMatch(/not confirmed within 90 seconds/);
    expect(String((await send({ status: 'FAILED' })).result)).toMatch(/finished as FAILED/);
  });

  it('may be made again as soon as another one took its number', async () => {
    account = { seqNum: 2n, latestLedger: 7 };
    const early = Array.from({ length: 5 }, () => missing(now - 60));
    const { result, seconds } = await send(...early, missing(now - 60, 7));
    expect(result).toBeInstanceOf(RetryableError);
    expect(String(result)).toMatch(/another one of this account instead/);
    expect(seconds).toBe(6);
  });

  it('may be made again if its storage got more expensive after the simulation', async () => {
    const failed = (code: string) => ({
      status: 'FAILED',
      resultXdr: {
        result: {
          type: 'txFailed',
          results: [
            { type: 'opInner', tr: { type: 'invokeHostFunction', invokeHostFunctionResult: { type: code } } },
          ],
        },
      },
    });
    const short = await send(failed('invokeHostFunctionInsufficientRefundableFee'));
    expect(short.result).toBeInstanceOf(RetryableError);
    expect(String(short.result)).toMatch(/storage got more expensive/);
    const refused = await send(failed('invokeHostFunctionTrapped'));
    expect(refused.result).not.toBeInstanceOf(RetryableError);
    expect(String(refused.result)).toMatch(/finished as FAILED$/);
  });

  it('is not made again while a server cannot know yet who took the number', async () => {
    account = { seqNum: 2n, latestLedger: 7 };
    const behind = Array.from({ length: 20 }, () => missing(now - 60));
    const { result, hash } = await send(...behind, { status: 'SUCCESS' });
    expect(result).toMatchObject({ txHash: hash });
  });

  it('may be made again if the network did not take it at all', async () => {
    const isRetryable = async (status: string, type?: string) => {
      const answer = { status, errorResult: type && { result: { type } } };
      vi.spyOn(server('mainnet').constructor.prototype, 'sendTransaction').mockResolvedValue(answer as never);
      const failure = await submitAndConfirm(signed().toXDR(), 'SUCCESS', 'mainnet').catch((err) => err);
      return failure instanceof RetryableError;
    };
    expect(await isRetryable('TRY_AGAIN_LATER')).toBe(true);
    expect(await isRetryable('ERROR', 'txBadSeq')).toBe(true);
    expect(await isRetryable('ERROR', 'txBadAuth')).toBe(false);
    expect(await isRetryable('DUPLICATE')).toBe(false);
  });
});

it('identifies a payment by the network that it was made on', () => {
  const args = [addr(recorded.contractId), addr(DEMO_MERCHANT), i128('5')];
  const builder = { fee: '100', networkPassphrase: Networks.PUBLIC };
  const tx = new TransactionBuilder(new Account(DEMO_MERCHANT, '0'), builder)
    .addOperation(
      Operation.invokeContractFunction({ contract: mainnet.usdc, function: 'transfer', args })
    )
    .setTimeout(60)
    .build();
  const paid = parseTransferEnvelope(tx.toXDR(), 'mainnet')!;
  expect(paid).toMatchObject({ asset: mainnet.usdc, amount: 5n, txHash: toHex(tx.hash()) });
  expect(parseTransferEnvelope(tx.toXDR(), 'testnet')!.txHash).not.toBe(paid.txHash);
});
