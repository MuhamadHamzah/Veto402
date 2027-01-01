// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type {
  AccountRule,
  AgentKeys,
  NetworkName,
  PaymentLimits,
} from '@veto402/sdk/smart-account';
import * as sdk from '@veto402/sdk/smart-account';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WalletApp } from '@/components/wallet/WalletApp';
import { WalletStar } from '@/components/wallet/WalletStar';

vi.mock('@/lib/guards', async (original) => ({
  ...(await original<object>()),
  KNOWN_GUARDS: { ['ab'.repeat(32)]: '0.3.0' },
  isTestOver: () => world.isTestOver,
}));

const { DEMO_MERCHANT, USDC_SAC, XLM_SAC } = sdk;
const { mainnet } = sdk.NETWORKS;

/** jsdom lacks this event, and React would then listen to an old name of it. */
vi.hoisted(() => Object.assign(globalThis, { AnimationEvent: class extends Event {} }));

/** What Stellar and the person's device would do. */
const world = vi.hoisted(() => ({
  passkey: { register: vi.fn(), find: vi.fn() },
  /** By the address of the wallet. Those on Mainnet have `@mainnet` behind it. */
  rules: new Map<string, unknown[]>(),
  usdc: '0',
  friendbot: vi.fn(),
  ledger: vi.fn(),
  /** Real XLM at the account that pays the network fees. */
  arrived: null as string | null,
  /** Whether our test with the enclave is over */
  isTestOver: false,
  exchange: vi.fn(),
  transfer: vi.fn(),
  at: (wallet: string, network = 'testnet') => (network === 'mainnet' ? `${wallet}@mainnet` : wallet),
}));

vi.mock('@veto402/sdk/passkey', () => {
  const owner = (contractId: string, network?: string): object => ({
    contractId,
    network,
    salt: contractId,
    payer: { publicKey: () => 'GPAYER' },
    toJSON: () => ({ contractId }),
    on: (other: string) => owner(contractId, other),
  });
  return {
    PasskeyOwner: {
      register: async (name: string, network: string) =>
        owner(await world.passkey.register(name), network),
      find: async (network: string) => owner(await world.passkey.find(), network),
      fromJSON: (saved: { contractId: string }, network: string) => owner(saved.contractId, network),
    },
  };
});

vi.mock('@veto402/sdk/smart-account', async (original) => {
  const real = await original<typeof sdk>();
  type Owner = { contractId: string; network?: NetworkName };
  type NewRule = Parameters<typeof real.guardRule>[0] & { asset: string; name: string };
  const rulesOf = (wallet: string, { network }: Owner) =>
    world.rules.get(world.at(wallet, network)) as AccountRule[];
  const tx = { txHash: 'f'.repeat(64) };
  return {
    ...real,
    readSmartAccount: async (contractId: string, network: NetworkName) => {
      const rules = world.rules.get(world.at(contractId, network));
      return rules ? { network, contractId, version: '0.8', rules: [...rules] } : null;
    },
    readTokenBalance: async (_: string, asset: string, network: NetworkName) =>
      asset === real.NETWORKS[network].usdc ? world.usdc : network === 'mainnet' ? '0' : '100000000000',
    fundWithFriendbot: world.friendbot,
    readSpendableXlm: async (_: string, network: NetworkName) =>
      network === 'mainnet' ? world.arrived : null,
    quoteUsdc: async (xlm: string) => String(BigInt(xlm) / 10n),
    buyUsdc: async (...order: unknown[]) => {
      world.usdc = await world.exchange(...order);
      return { ...tx, usdc: world.usdc };
    },
    submitTransfer: async (...order: unknown[]) => {
      await world.transfer(...order);
      return tx;
    },
    sendTestUsdc: async () => {
      world.usdc = '50000000';
      return tx;
    },
    createSmartAccount: async ({ contractId, network }: Owner) => {
      await world.ledger();
      world.rules.set(world.at(contractId, network), [
        { id: 0, name: 'multisig', contract: null, signers: [], policies: [] },
      ]);
      return tx;
    },
    guardRule: (rule: NewRule) => {
      real.guardRule(rule);
      return rule;
    },
    submitAddRule: async (owner: Owner, wallet: string, rule: NewRule) => {
      const agent = Buffer.from(StrKey.decodeEd25519PublicKey(rule.agentPublicKey));
      const contracts = real.NETWORKS[rule.network ?? 'testnet'];
      rulesOf(wallet, owner).push({
        id: rulesOf(wallet, owner).length,
        name: rule.name,
        contract: rule.asset,
        signers: [
          { address: contracts.ed25519VerifierId, key: agent.toString('hex') },
          {
            address: real.isEnclaveIdentity(rule.guardPublicKey)
              ? contracts.enclaveVerifierId
              : contracts.guardVerifierId,
            key: rule.guardPublicKey,
          },
        ],
        policies: [contracts.policyId],
        limits: { ...rule.limits, spentInWindow: '0' },
      });
      return tx;
    },
    submitSetLimits: async (owner: Owner, wallet: string, id: number, limits: PaymentLimits) => {
      const rules = rulesOf(wallet, owner).map((rule) =>
        rule.id === id ? { ...rule, limits: { ...limits, spentInWindow: '0' } } : rule
      );
      world.rules.set(world.at(wallet, owner.network), rules);
      return tx;
    },
    submitRemoveRule: async (owner: Owner, wallet: string, id: number) => {
      const rules = rulesOf(wallet, owner).filter((rule) => rule.id !== id);
      world.rules.set(world.at(wallet, owner.network), rules);
      return tx;
    },
  };
});

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1));
const OTHER_WALLET = StrKey.encodeContract(Buffer.alloc(32, 2));
const newKeys = (): AgentKeys => ({
  agentPublicKey: Keypair.random().publicKey(),
  guardPublicKey: `01${'ab'.repeat(32)}`,
});
const demoKeys = newKeys();
const ENCLAVE = 'ab'.repeat(32);
const enclaveIs = (isUp: boolean) => ({ url: 'https://guard.example', publicKey: ENCLAVE, isUp });
let answers: Record<string, unknown>;
let requests: string[];

/** Opens the page, with a link from an agent if there is one. */
function openPage(link: Record<string, string> = {}) {
  window.history.replaceState(null, '', `/wallet?${new URLSearchParams(link)}`);
  render(<WalletApp />);
}

async function createWallet() {
  world.passkey.register.mockResolvedValue(WALLET);
  await waitFor(() => expect(button('Create wallet with passkey').disabled).toBe(false));
  fireEvent.click(button('Create wallet with passkey'));
  await screen.findByText('10,000 XLM');
}

/**
 * When the visitor comes back to the page, it reads the ledger again. It starts to listen for that a
 * moment after it has shown the wallet, so one visit may be too early.
 */
const comeBackUntil = <T,>(check: () => T) =>
  waitFor(() => {
    fireEvent.focus(window);
    return check();
  });

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const limitsOf = (id: number) => (world.rules.get(WALLET)![id] as AccountRule).limits;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  world.rules.clear();
  world.usdc = '0';
  world.arrived = null;
  world.isTestOver = false;
  world.friendbot.mockResolvedValue(undefined);
  world.ledger.mockResolvedValue(undefined);
  answers = { keys: [{ ...demoKeys, site: 'localhost' }], prepare: { ready: true }, enclave: enclaveIs(false) };
  requests = [];
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    const { step } = init ? JSON.parse(String(init.body)) : { step: 'enclave' };
    requests.push(step);
    if (answers[step]) return Response.json(answers[step]);
    return Response.json({ error: `No answer to ${step}` }, { status: 502 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('A wallet with a passkey', () => {
  it('is made once and opens by itself the next time', async () => {
    openPage();
    await createWallet();
    expect(world.friendbot.mock.calls.flat().sort()).toEqual([WALLET, 'GPAYER']);
    cleanup();
    openPage();
    await screen.findByText('10,000 XLM');
    expect(world.passkey.register).toHaveBeenCalledOnce();
    expect(world.passkey.find).not.toHaveBeenCalled();
  });

  it('says what really happens while it is made', async () => {
    const finish: Record<string, () => void> = {};
    const wait = (step: string) => new Promise<void>((done) => (finish[step] = done));
    world.passkey.register.mockImplementation(() => wait('touch').then(() => WALLET));
    world.friendbot.mockImplementation((account: string) => wait(account));
    world.ledger.mockImplementation(() => wait('ledger'));
    openPage();
    await waitFor(() => expect(button('Create wallet with passkey').disabled).toBe(false));
    fireEvent.click(button('Create wallet with passkey'));

    await screen.findByText(/^One touch/);
    finish.touch!();
    await screen.findByText('That touch is now your key');
    await waitFor(() => expect(finish.GPAYER).toBeDefined());
    finish.GPAYER!();
    await screen.findByText('Placing your wallet among the stars');
    finish.ledger!();
    await screen.findByText(/^Slipping 10,000/);
    finish[WALLET]!();
    await screen.findByText('10,000 XLM');
  });

  it('shows good news for a moment, but an error until the person has seen it', async () => {
    openPage();
    await createWallet();
    fireEvent.animationEnd(screen.getByRole('status'));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Created the wallet.')).toBeTruthy(); // Still under "What happened".

    fireEvent.click(button('Allow with passkey'));
    fireEvent.click(await screen.findByRole('button', { name: /Trick it into stealing/ }));
    fireEvent.animationEnd(await screen.findByRole('alert'));
    expect(screen.getByRole('alert').textContent).toContain('No answer to steal');
  });

  it('has a star of its own that never changes', () => {
    const draw = (address: string) => renderToStaticMarkup(<WalletStar address={address} />);
    const addresses = Array.from({ length: 300 }, () => StrKey.encodeContract(Keypair.random().rawPublicKey()));
    const stars = addresses.map(draw);
    const shapes = stars.map((star) => star.match(/ d="[^"]+"/g)!.join());
    expect(new Set(shapes).size).toBe(addresses.length);
    expect(stars.join()).not.toMatch(/NaN|undefined/);
    expect(addresses.map(draw)).toEqual(stars);
  });

  it('is finished with the same passkey after its creation was interrupted', async () => {
    world.friendbot.mockRejectedValue(new Error('Friendbot is busy'));
    world.passkey.register.mockResolvedValue(WALLET);
    openPage();
    await waitFor(() => expect(button('Create wallet with passkey').disabled).toBe(false));
    fireEvent.click(button('Create wallet with passkey'));
    expect((await screen.findByRole('alert')).textContent).toContain('Friendbot is busy');

    world.friendbot.mockResolvedValue(undefined);
    fireEvent.click(button('Try again'));
    await screen.findByText('10,000 XLM');
    expect(world.passkey.register).toHaveBeenCalledOnce();
  });

  it('is not made when the person closes the passkey prompt', async () => {
    world.passkey.register.mockRejectedValue(new DOMException('Not allowed', 'NotAllowedError'));
    openPage();
    await waitFor(() => expect(button('Create wallet with passkey').disabled).toBe(false));
    fireEvent.click(button('Create wallet with passkey'));
    expect((await screen.findByRole('alert')).textContent).toContain('nothing has changed');
    expect(world.friendbot).not.toHaveBeenCalled();
    expect(button('Create wallet with passkey').disabled).toBe(false);
  });
});

describe('The demo agent', () => {
  it('gets the allowance that the person set, and shows why the wallet refused it', async () => {
    openPage();
    await createWallet();
    fireEvent.change(screen.getByLabelText('XLM per payment'), { target: { value: '0.5' } });
    fireEvent.click(button('Allow with passkey'));
    const agent = within(await screen.findByTestId('wallet-agent'));
    expect(limitsOf(1)).toMatchObject({
      merchants: [DEMO_MERCHANT],
      perTxCap: '5000000',
      dailyCap: '50000000',
      purpose: 'Weather data',
    });

    answers.steal = { payTo: DEMO_MERCHANT, amount: '10000000000', refusal: 'Refused (#4105)' };
    fireEvent.click(agent.getByRole('button', { name: /Trick it into stealing/ }));
    expect(await agent.findByText('Your wallet refused to pay 1,000 XLM')).toBeTruthy();
    expect(agent.getByText('Refused (#4105)')).toBeTruthy();
  });

  it('buys only what the person wrote down, until the person changes it', async () => {
    openPage();
    await createWallet();
    fireEvent.change(screen.getByTestId('wallet-purpose'), { target: { value: 'Weather in Bali' } });
    fireEvent.click(button('Allow with passkey'));
    const agent = within(await screen.findByTestId('wallet-agent'));
    expect(agent.getByText('Weather in Bali')).toBeTruthy();

    const refusal = 'Refused (#4109)';
    const refused = { payTo: DEMO_MERCHANT, amount: '100000', refusal };
    answers.stray = { ...refused, purpose: 'Weather in Bali' };
    fireEvent.click(agent.getByRole('button', { name: /buying trading signals/ }));
    expect(await agent.findByText('Your wallet refused to pay 0.01 XLM')).toBeTruthy();
    expect(agent.getByText('“Weather in Bali”')).toBeTruthy();
    expect(agent.getByText(refusal)).toBeTruthy();
    const notes = (text: string) => screen.findAllByText(text);
    expect(await notes('Your wallet refused to buy trading signals for 0.01 XLM.')).toBeTruthy();

    answers.buy = { ...refused, purpose: 'Coffee' };
    fireEvent.click(agent.getByRole('button', { name: /Let it buy weather data/ }));
    expect(await notes('Your wallet refused to buy weather data for 0.01 XLM.')).toBeTruthy();

    fireEvent.click(agent.getByRole('button', { name: 'Change what it may do' }));
    fireEvent.change(agent.getByTestId('wallet-purpose'), { target: { value: ' ' } });
    expect(agent.getByText(/may buy anything within the limits/)).toBeTruthy();
    fireEvent.click(agent.getByRole('button', { name: 'Save with passkey' }));
    await waitFor(() => expect(agent.queryByText('Weather in Bali')).toBeNull());
    expect(limitsOf(1)).not.toHaveProperty('purpose');
  });

  it('asks the person about something that may fit, and buys it after one touch', async () => {
    openPage();
    await createWallet();
    fireEvent.click(button('Allow with passkey'));
    const agent = within(await screen.findByTestId('wallet-agent'));
    expect(limitsOf(1)).toMatchObject({ sites: { [DEMO_MERCHANT]: 'localhost' } });

    const offer = { site: 'localhost', path: '/api/x402/sunset', description: 'Sunset times' };
    const order = { payTo: DEMO_MERCHANT, amount: '100000' };
    answers.doubt = { ...order, purpose: 'Weather data', unsure: true, offer };
    fireEvent.click(agent.getByRole('button', { name: /buy sunset times/ }));
    expect(await agent.findByText(/The AI guard asks you first/)).toBeTruthy();
    expect(agent.getByText(/cannot tell whether that fits/).textContent).toMatch(/“Sunset times” for 0\.01 XLM/);

    answers.doubt = { ...order, explorerUrl: 'https://example.org/tx', guard: { label: 'SAFE', latencyMs: 9 } };
    fireEvent.click(agent.getByRole('button', { name: 'Allow this item with passkey' }));
    expect(await agent.findByText('Paid 0.01 XLM')).toBeTruthy();
    expect(limitsOf(1)!.items).toEqual([{ name: 'Sunset times', id: sdk.itemId('localhost', offer) }]);
    expect(agent.getByText(/because you allowed it yourself/)).toBeTruthy();
    expect(requests.filter((step) => step === 'doubt')).toHaveLength(2);
  });

  it('gets the guard in the enclave, and another one when that machine is off', async () => {
    const site = 'www.veto402.tech';
    answers.keys = [{ ...demoKeys, guardPublicKey: ENCLAVE, site }, { ...demoKeys, site: 'localhost' }];
    answers.enclave = enclaveIs(true);
    openPage();
    await createWallet();
    fireEvent.click(button('Allow with passkey'));
    const agent = within(await screen.findByTestId('wallet-agent'));
    expect(agent.getByTestId('wallet-enclave').textContent).toMatch(/Veto402 0\.3\.0 in an Intel enclave/);
    expect(limitsOf(1)).toMatchObject({ sites: { [DEMO_MERCHANT]: site } });
    const refusal = 'MissingRiskCoSignature (#4109)';
    answers.steal = { payTo: DEMO_MERCHANT, amount: '10000000000', refusal, explorerUrl: 'https://example.org/tx' };
    fireEvent.click(agent.getByRole('button', { name: /stealing/ }));
    expect(await agent.findByText(/Its guard is on another machine, and signs for nobody/)).toBeTruthy();
    cleanup();

    answers.keys = [{ ...demoKeys, site: 'localhost' }];
    answers.enclave = enclaveIs(false);
    openPage();
    const stopped = within(await screen.findByTestId('wallet-agent'));
    expect(await stopped.findByText(/The machine of this guard is off\. Your money is safe/)).toBeTruthy();
    expect(stopped.queryByRole('button', { name: /buy weather data/ })).toBeNull();
    cleanup();

    world.isTestOver = true;
    openPage();
    expect(await screen.findByText(/Our test with this guard is over, so it is off\. Your money is safe/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow with passkey' }));
    expect(await screen.findByRole('button', { name: /buy weather data/ })).toBeTruthy();
    expect(world.rules.get(WALLET)).toHaveLength(3);
  });

  it('is not offered by a server without Testnet, but own agents are', async () => {
    answers.keys = { skipped: true };
    openPage();
    await createWallet();
    expect(await screen.findByText('Connect your own agent')).toBeTruthy();
    expect(screen.getByText(/VETO402_ACCOUNT/).textContent).toContain(WALLET);
    expect(screen.queryByText('Try our demo agent')).toBeNull();
  });

  it('is not the only one that can have the guard in the enclave', async () => {
    const config = () => screen.getByText(/VETO402_ACCOUNT/).textContent;
    answers.enclave = enclaveIs(true);
    openPage();
    await createWallet();
    fireEvent.click(button('Connect your own'));
    const { url, publicKey } = enclaveIs(true);
    expect((screen.getByLabelText(/^In our enclave/) as HTMLInputElement).checked).toBe(true);
    expect(JSON.parse(config()!).mcpServers.veto402.env).toMatchObject({
      VETO402_GUARD_URL: url,
      VETO402_GUARD_KEY: publicKey,
    });
    expect(screen.getByText(/www\.veto402\.tech\/api\/x402\/approved/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/^On the computer of your agent/));
    expect(config()).not.toContain('VETO402_GUARD');
    cleanup();

    answers.enclave = enclaveIs(false);
    openPage();
    await screen.findByText('10,000 XLM');
    fireEvent.click(button('Connect your own'));
    expect(screen.getByText(/our machine with the enclave is off right now/)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(config()).not.toContain('VETO402_GUARD');
    cleanup();

    world.isTestOver = true;
    openPage();
    await screen.findByText('10,000 XLM');
    fireEvent.click(button('Connect your own'));
    expect(screen.getByText(/our test with an enclave ended on 2 January 2027/)).toBeTruthy();
  });
});

describe('A link from an agent', () => {
  const keys = newKeys();
  const merchant = Keypair.random().publicKey();
  const link = {
    wallet: WALLET,
    agent: keys.agentPublicKey,
    guard: keys.guardPublicKey,
    merchant,
    asset: USDC_SAC,
    amount: '20000000',
    site: 'shop.example',
  };

  it('allows the payment that it asks for, and nothing more', async () => {
    openPage(link);
    expect(screen.getByText(/Open the wallet to answer/)).toBeTruthy();
    await createWallet();
    const request = within(screen.getByTestId('wallet-request'));
    expect(request.getByText('2 USDC')).toBeTruthy();
    expect(request.getByText(/belongs to shop.example/)).toBeTruthy();
    expect(request.getByText(keys.agentPublicKey)).toBeTruthy();
    expect(request.queryByTestId('wallet-enclave')).toBeNull();
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));

    expect(await request.findByText(/You allow this. Tell your agent to try again/)).toBeTruthy();
    expect(world.rules.get(WALLET)![1]).toMatchObject({ name: 'My agent', contract: USDC_SAC });
    expect(limitsOf(1)).toMatchObject({
      merchants: [merchant],
      perTxCap: '20000000',
      dailyCap: '200000000',
    });
    fireEvent.click(request.getByRole('button', { name: 'OK' }));
    expect(screen.queryByTestId('wallet-request')).toBeNull();
    expect(window.location.search).toBe('');
  });

  it.each([
    ['a version of Veto402', 'ab'.repeat(32), /Veto402 0\.3\.0 in an Intel enclave/],
    ['a program that it does not know', 'cd'.repeat(32), /not a version of Veto402 that this page knows/],
  ])('says that the guard in an enclave is %s', async (_, guard, message) => {
    openPage({ ...link, guard });
    await createWallet();
    const request = within(screen.getByTestId('wallet-request'));
    expect(request.getByTestId('wallet-enclave').textContent).toMatch(message);
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    await request.findByText(/You allow this/);
    const card = within(screen.getByTestId('wallet-agent'));
    expect(card.getByText(/guard has to sign every payment too/)).toBeTruthy();
    expect(card.getByTestId('wallet-enclave').textContent).toMatch(message);
  });

  it('offers test USDC when the wallet has too little for the payment', async () => {
    openPage(link);
    await createWallet();
    const request = within(screen.getByTestId('wallet-request'));
    expect(request.getByText(/does not have that much USDC/)).toBeTruthy();
    fireEvent.click(request.getByRole('button', { name: 'Add 5 test USDC' }));
    await waitFor(() => expect(request.queryByText(/does not have that much/)).toBeNull());
  });

  it('adds a shop to what a known agent may pay already', async () => {
    openPage(link);
    await createWallet();
    fireEvent.click(button('Ignore'));
    const limits = { merchants: [DEMO_MERCHANT], perTxCap: '90000000', dailyCap: '90000000' };
    const rule = { ...keys, limits, asset: USDC_SAC, name: 'Research' };
    await sdk.submitAddRule({} as never, WALLET, rule as never);
    cleanup();

    openPage(link);
    const request = within(await screen.findByTestId('wallet-request'));
    expect(request.getByText('Research')).toBeTruthy();
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    await waitFor(() =>
      expect(limitsOf(1)).toMatchObject({ ...limits, merchants: [DEMO_MERCHANT, merchant] })
    );
    expect(world.rules.get(WALLET)).toHaveLength(2);
    cleanup();

    openPage(link);
    const repeated = within(await screen.findByTestId('wallet-request'));
    expect(repeated.getByText(/You allow this/)).toBeTruthy();
    expect(repeated.queryByRole('button', { name: 'Allow with passkey' })).toBeNull();
  });

  it('asks to change the sentence of the owner when the item does not fit it', async () => {
    openPage(link);
    await createWallet();
    fireEvent.click(button('Ignore'));
    const purpose = 'Weather data';
    const limits = { merchants: [merchant], perTxCap: '90000000', dailyCap: '90000000', purpose };
    const rule = { ...keys, limits, asset: USDC_SAC, name: 'Research' };
    await sdk.submitAddRule({} as never, WALLET, rule as never);
    cleanup();

    openPage({ ...link, item: 'Tomorrow’s <b>stock picks</b>', purpose });
    const request = within(await screen.findByTestId('wallet-request'));
    expect(request.getByText('“Tomorrow’s <b>stock picks</b>”')).toBeTruthy();
    expect(request.getByText(/only “Weather data”.*does not fit.*change that sentence/)).toBeTruthy();
    expect(request.queryByRole('button', { name: /Allow this item/ })).toBeNull(); // The link has no id.
    const field = request.getByTestId('wallet-purpose') as HTMLInputElement;
    expect(field.value).toBe(purpose);
    fireEvent.change(field, { target: { value: 'Weather data and stock picks' } });
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(limitsOf(1)).toMatchObject({ ...limits, purpose: 'Weather data and stock picks' });
  });

  /** Opens a link about something that the AI guard did not sign, from an agent that may buy weather data. */
  async function openAboutItem(change: Record<string, string> = {}) {
    const purpose = 'Weather data';
    const offer = { path: '/sunset', description: 'Sunset times' };
    const limits = { merchants: [DEMO_MERCHANT], perTxCap: '90000000', dailyCap: '90000000', purpose };
    openPage(link);
    await createWallet();
    fireEvent.click(button('Ignore'));
    const rule = { ...keys, limits, asset: USDC_SAC, name: 'Research' };
    await sdk.submitAddRule({} as never, WALLET, rule as never);
    cleanup();
    const id = sdk.itemId(link.site, offer);
    openPage({ ...link, purpose, item: offer.description, path: offer.path, id, unsure: '1', ...change });
    return { limits, item: { name: 'Sunset times', id } };
  }

  it('lets the owner allow just the one item that the AI guard is not sure about', async () => {
    const { limits, item } = await openAboutItem();
    const request = within(await screen.findByTestId('wallet-request'));
    expect(request.getByText('“Sunset times”')).toBeTruthy();
    expect(request.getByText(/only “Weather data”.*cannot tell whether this fits, so it asks you/)).toBeTruthy();
    expect(request.queryByTestId('wallet-purpose')).toBeNull();
    fireEvent.click(request.getByRole('button', { name: 'Allow this item with passkey' }));
    expect(await request.findByText(/You allow this. Tell your agent to try again/)).toBeTruthy();
    expect(limitsOf(1)).toMatchObject({
      ...limits,
      merchants: [DEMO_MERCHANT, merchant],
      sites: { [merchant]: 'shop.example' },
      items: [item],
    });

    // Later changes keep all that, until the owner takes the item back.
    const agent = within(screen.getByTestId('wallet-agent'));
    expect(agent.getByText('“Sunset times”')).toBeTruthy();
    expect(agent.getByText(/shop\.example/)).toBeTruthy();
    fireEvent.click(agent.getByRole('button', { name: 'Change what it may do' }));
    fireEvent.change(agent.getByLabelText('USDC per payment'), { target: { value: '3' } });
    fireEvent.click(agent.getByRole('button', { name: 'Save with passkey' }));
    await waitFor(() => expect(limitsOf(1)!.perTxCap).toBe('30000000'));
    expect(limitsOf(1)).toMatchObject({ sites: { [merchant]: 'shop.example' }, items: [item] });
    fireEvent.click(await agent.findByRole('button', { name: 'Change what it may do' }));
    fireEvent.click(agent.getByRole('button', { name: 'Remove Sunset times' }));
    fireEvent.click(agent.getByRole('button', { name: 'Save with passkey' }));
    await waitFor(() => expect(limitsOf(1)!.items).toEqual([]));
  });

  it('can still change the sentence instead', async () => {
    const { limits } = await openAboutItem({ unsure: '' });
    const request = within(await screen.findByTestId('wallet-request'));
    expect(request.getByText(/says that this does not fit/)).toBeTruthy();
    fireEvent.click(request.getByRole('button', { name: 'Change what it may do' }));
    fireEvent.change(request.getByTestId('wallet-purpose'), { target: { value: 'Weather and sunset' } });
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(limitsOf(1)).toMatchObject({ ...limits, merchants: [DEMO_MERCHANT, merchant], purpose: 'Weather and sunset' });
  });

  it.each([['item', 'Sunset time'], ['path', '/sunrise'], ['site', 'shop.exam']])(
    'has to be sent again when the %s was not copied correctly',
    async (part, text) => {
      await openAboutItem({ [part]: text });
      expect(await screen.findByText(/Ask it to send the link again/)).toBeTruthy();
      expect(screen.queryByTestId('wallet-request')).toBeNull();
    }
  );

  it('moves an agent to another guard, with the same limits as before', async () => {
    const limits = { merchants: [merchant], perTxCap: '90000000', dailyCap: '90000000', purpose: 'Weather data' };
    openPage(link);
    await createWallet();
    fireEvent.click(button('Ignore'));
    const rule = { ...keys, guardPublicKey: ENCLAVE, limits, asset: USDC_SAC, name: 'Research' };
    await sdk.submitAddRule({} as never, WALLET, rule as never);
    cleanup();

    openPage(link);
    const request = within(await screen.findByTestId('wallet-request'));
    expect(request.getByText(/another AI guard than before. Allow that only if you changed/)).toBeTruthy();
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(world.rules.get(WALLET)).toHaveLength(3);
    expect(limitsOf(2)).toMatchObject(limits);
  });

  it('replaces an older allowance of the agent that does not need its guard', async () => {
    openPage(link);
    await createWallet();
    const limits = { merchants: [merchant], perTxCap: '90000000', dailyCap: '90000000', purpose: 'Weather data' };
    const oldGuard = { ...keys, guardPublicKey: `01${'cd'.repeat(32)}` };
    const rule = { ...oldGuard, limits, asset: USDC_SAC, name: 'Research' };
    await sdk.submitAddRule({} as never, WALLET, rule as never);
    cleanup();

    openPage(link);
    const request = within(await screen.findByTestId('wallet-request'));
    fireEvent.click(request.getByRole('button', { name: 'Remove it with passkey' }));
    fireEvent.click(await request.findByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(world.rules.get(WALLET)).toMatchObject([
      { id: 0 },
      { name: 'Research', signers: [{}, { key: keys.guardPublicKey }], limits },
    ]);
  });

  it('is answered from the wallet that it is about', async () => {
    await sdk.createSmartAccount({ contractId: OTHER_WALLET } as never, new Uint8Array());
    world.passkey.find.mockResolvedValue(OTHER_WALLET);
    openPage({ ...link, wallet: OTHER_WALLET });
    await createWallet();
    expect(screen.queryByTestId('wallet-request')).toBeNull();
    expect(screen.getByText('What happened')).toBeTruthy();

    fireEvent.click(button('Open that wallet with its passkey'));
    expect(await screen.findByTestId('wallet-request')).toBeTruthy();
    expect(screen.queryByText('What happened')).toBeNull();
  });

  it.each(['wallet', 'agent', 'guard', 'merchant'] as const)(
    'has to be sent again when its %s is not complete',
    async (part) => {
      openPage({ ...link, [part]: link[part].slice(0, -1) });
      await createWallet();
      expect(screen.queryByTestId('wallet-request')).toBeNull();
      expect(screen.getByText(/Ask it to send the link again/)).toBeTruthy();
      fireEvent.click(button('OK'));
      expect(screen.queryByText(/Ask it to send the link again/)).toBeNull();
    }
  );

  it('says so when a shop asks for an asset that the page does not know', async () => {
    openPage({ ...link, asset: OTHER_WALLET });
    await createWallet();
    const request = within(screen.getByTestId('wallet-request'));
    expect(request.getByText(/only allow payments in XLM and USDC/)).toBeTruthy();
    expect(request.queryByRole('button', { name: 'Allow with passkey' })).toBeNull();
  });
});

describe('Real money', () => {
  const onMainnet = { network: 'mainnet' };
  const rulesOnMainnet = () => world.rules.get(world.at(WALLET, 'mainnet')) as AccountRule[];

  async function createPasskey() {
    world.passkey.register.mockResolvedValue(WALLET);
    await waitFor(() => expect(button('Create wallet with passkey').disabled).toBe(false));
    fireEvent.click(button('Create wallet with passkey'));
    expect((await screen.findByTestId('wallet-deposit')).textContent).toBe('GPAYER');
  }

  /** Makes the passkey, and then sends XLM to the account that the page shows. */
  async function createWithMoney(xlm: string) {
    await createPasskey();
    world.arrived = xlm;
    await comeBackUntil(() => expect(screen.queryByText(/^Waiting for your XLM/)).toBeNull());
  }

  it('is waited for, and then the wallet makes itself', async () => {
    openPage(onMainnet);
    expect(screen.getByText(/This is real money/)).toBeTruthy();
    await createWithMoney('5000000');
    expect(await screen.findByText(/0.5 XLM arrived. .* needs at least 1 more/)).toBeTruthy();
    expect(rulesOnMainnet()).toBeUndefined();
    cleanup();

    // The person comes back later, and the rest of the money has arrived.
    world.arrived = '90000000';
    openPage(onMainnet);
    expect((await screen.findByTestId('wallet-balance')).textContent).toBe('0 USDC');
    expect(world.passkey.register).toHaveBeenCalledOnce();
    expect(rulesOnMainnet()).toHaveLength(1);
  });

  it('can also be waited for on another device', async () => {
    openPage(onMainnet);
    await createPasskey();
    // Only a wallet on the ledger tells the public key of a passkey, and one on Testnet is free.
    await waitFor(() => expect(world.friendbot.mock.calls.flat()).toEqual(['GPAYER', WALLET]));
    expect(world.rules.has(WALLET)).toBe(true);
    expect(rulesOnMainnet()).toBeUndefined();
    cleanup();

    localStorage.clear();
    world.arrived = '90000000';
    world.passkey.find.mockResolvedValue(WALLET);
    openPage(onMainnet);
    await waitFor(() => expect(button(/open it with my passkey/).disabled).toBe(false));
    fireEvent.click(button(/open it with my passkey/));
    expect((await screen.findByTestId('wallet-balance')).textContent).toBe('0 USDC');
    expect(rulesOnMainnet()).toHaveLength(1);
  });

  it('goes into the wallet as USDC, at the price that the page showed', async () => {
    openPage(onMainnet);
    await createWithMoney('90000000');
    const sum = (await screen.findByLabelText('XLM to add')) as HTMLInputElement;
    expect(sum.value).toBe('7'); // 2 XLM stay for network fees.
    await screen.findByRole('button', { name: 'Add as USDC, about 0.7 USDC' });

    fireEvent.change(sum, { target: { value: '8' } });
    fireEvent.click(button(/^Add as USDC/));
    expect((await screen.findByRole('alert')).textContent).toMatch(/at most 7 XLM/);
    expect(world.exchange).not.toHaveBeenCalled();

    world.exchange.mockResolvedValue('5010000');
    fireEvent.change(sum, { target: { value: '5' } });
    fireEvent.click(button(/^Add as USDC/));
    expect(await screen.findAllByText('Added 0.501 USDC.')).toBeTruthy();
    const order = { xlm: '50000000', minUsdc: '4950000' };
    expect(world.exchange).toHaveBeenCalledWith(expect.anything(), WALLET, order, 'mainnet');
    expect(screen.getByTestId('wallet-balance').textContent).toBe('0.501 USDC');

    fireEvent.click(button('Add as XLM'));
    await waitFor(() => expect(world.transfer).toHaveBeenCalledOnce());
    const transfer = { payTo: WALLET, asset: mainnet.xlm, amount: '70000000' };
    expect(world.transfer).toHaveBeenCalledWith(expect.anything(), transfer, 'mainnet');
  });

  it('has a wallet of its own, for the same passkey', async () => {
    openPage();
    await createWallet();
    expect(button(/^Testnet/).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button(/^Mainnet/));
    await screen.findByTestId('wallet-deposit');
    expect(window.location.search).toBe('?network=mainnet');
    expect(screen.queryByText('Created the wallet.')).toBeNull();
    cleanup();

    // The page remembers the choice, but links from agents on Testnet do not name their network.
    openPage();
    await screen.findByTestId('wallet-deposit');
    cleanup();
    openPage({ wallet: WALLET });
    await screen.findByText('10,000 XLM');
    expect(world.passkey.register).toHaveBeenCalledOnce();
  });

  it('is only for agents of the person, not for our demo agent', async () => {
    openPage(onMainnet);
    await createWithMoney('90000000');
    expect(await screen.findByText('Connect your own agent')).toBeTruthy();
    const config = screen.getByText(/VETO402_ACCOUNT/).textContent;
    expect(config).toContain('"VETO402_NETWORK": "mainnet"');
    expect(screen.getByText(/stellar\.org/).textContent).toContain('0.01 USDC');
    expect(requests).toEqual(['enclave']);
  });

  it('can be spent by an agent that the person allows, with the contracts of Mainnet', async () => {
    const keys = newKeys();
    const merchant = Keypair.random().publicKey();
    openPage({
      ...onMainnet,
      wallet: WALLET,
      agent: keys.agentPublicKey,
      guard: keys.guardPublicKey,
      merchant,
      asset: mainnet.usdc,
      amount: '100000',
      site: 'stellar.org',
    });
    await createWithMoney('90000000');
    const request = within(await screen.findByTestId('wallet-request'));
    expect(request.getByText('0.01 USDC')).toBeTruthy();
    expect(request.getByText(/Add some under/)).toBeTruthy();
    expect(request.queryByRole('button', { name: /test USDC/ })).toBeNull();
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(rulesOnMainnet()[1]).toMatchObject({
      contract: mainnet.usdc,
      policies: [mainnet.policyId],
      limits: { merchants: [merchant], perTxCap: '100000', dailyCap: '1000000' },
    });
    fireEvent.click(request.getByRole('button', { name: 'OK' }));
    expect(window.location.search).toBe('?network=mainnet');
    expect(world.rules.get(WALLET)).toHaveLength(1); // On Testnet, only the owner's own rule.
  });
});

it('warns about a rule that lets an agent pay without the AI guard', async () => {
  openPage();
  await createWallet();
  const { agentPublicKey } = newKeys();
  await sdk.submitAddRule({} as never, WALLET, {
    agentPublicKey,
    guardPublicKey: 'nobody',
    limits: { merchants: 'any', perTxCap: '1', dailyCap: '1' },
    asset: XLM_SAC,
    name: 'Unsafe',
  } as never);
  const [rule] = world.rules.get(WALLET)!.slice(1) as AccountRule[];
  rule!.signers.pop();
  const warning = await comeBackUntil(() => screen.getByText(/does not need the Veto402 guard/));
  const agent = within(warning.closest('[data-testid="wallet-agent"]') as HTMLElement);
  expect(agent.queryByText(/May pay/)).toBeNull();
});
