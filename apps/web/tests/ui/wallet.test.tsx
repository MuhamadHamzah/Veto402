// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { AccountRule, AgentKeys, PaymentLimits } from '@veto402/sdk/smart-account';
import * as sdk from '@veto402/sdk/smart-account';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WalletApp } from '@/components/wallet/WalletApp';
import { WalletStar } from '@/components/wallet/WalletStar';

const { DEMO_MERCHANT, TESTNET_POLICY_ID, TESTNET_VERIFIER_ID, USDC_SAC, XLM_SAC } = sdk;
const ED25519 = sdk.OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID;

/** jsdom lacks this event, and React would then listen to an old name of it. */
vi.hoisted(() => Object.assign(globalThis, { AnimationEvent: class extends Event {} }));

/** What Stellar Testnet and the person's device would do. */
const world = vi.hoisted(() => ({
  passkey: { register: vi.fn(), find: vi.fn() },
  rules: new Map<string, unknown[]>(),
  usdc: '0',
  friendbot: vi.fn(),
  ledger: vi.fn(),
}));

vi.mock('@veto402/sdk/passkey', () => {
  const owner = (contractId: string) => ({
    contractId,
    salt: contractId,
    payer: { publicKey: () => 'GPAYER' },
    toJSON: () => ({ contractId }),
  });
  return {
    PasskeyOwner: {
      register: async (name: string) => owner(await world.passkey.register(name)),
      find: async () => owner(await world.passkey.find()),
      fromJSON: (saved: { contractId: string }) => owner(saved.contractId),
    },
  };
});

vi.mock('@veto402/sdk/smart-account', async (original) => {
  const real = await original<typeof sdk>();
  type Owner = { contractId: string };
  type NewRule = AgentKeys & { limits: PaymentLimits; asset: string; name: string };
  const rulesOf = (wallet: string) => world.rules.get(wallet) as AccountRule[];
  const tx = { txHash: 'f'.repeat(64) };
  return {
    ...real,
    readSmartAccount: async (contractId: string) =>
      world.rules.has(contractId)
        ? { contractId, version: '0.8', rules: [...rulesOf(contractId)] }
        : null,
    readTokenBalance: async (_: string, asset: string) =>
      asset === real.USDC_SAC ? world.usdc : '100000000000',
    fundWithFriendbot: world.friendbot,
    sendTestUsdc: async () => {
      world.usdc = '50000000';
      return tx;
    },
    createSmartAccount: async ({ contractId }: Owner) => {
      await world.ledger();
      world.rules.set(contractId, [
        { id: 0, name: 'multisig', contract: null, signers: [], policies: [] },
      ]);
      return tx;
    },
    guardRule: (rule: NewRule) => {
      real.guardRule(rule);
      return rule;
    },
    submitAddRule: async (_: Owner, wallet: string, rule: NewRule) => {
      const agent = Buffer.from(StrKey.decodeEd25519PublicKey(rule.agentPublicKey));
      rulesOf(wallet).push({
        id: rulesOf(wallet).length,
        name: rule.name,
        contract: rule.asset,
        signers: [
          { address: ED25519, key: agent.toString('hex') },
          { address: TESTNET_VERIFIER_ID, key: rule.guardPublicKey },
        ],
        policies: [TESTNET_POLICY_ID],
        limits: { ...rule.limits, spentInWindow: '0' },
      });
      return tx;
    },
    submitSetLimits: async (_: Owner, wallet: string, id: number, limits: PaymentLimits) => {
      const rules = rulesOf(wallet).map((rule) =>
        rule.id === id ? { ...rule, limits: { ...limits, spentInWindow: '0' } } : rule
      );
      world.rules.set(wallet, rules);
      return tx;
    },
    submitRemoveRule: async (_: Owner, wallet: string, id: number) => {
      world.rules.set(wallet, rulesOf(wallet).filter((rule) => rule.id !== id));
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
let answers: Record<string, unknown>;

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

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const limitsOf = (id: number) => (world.rules.get(WALLET)![id] as AccountRule).limits;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  world.rules.clear();
  world.usdc = '0';
  world.friendbot.mockResolvedValue(undefined);
  world.ledger.mockResolvedValue(undefined);
  answers = { keys: demoKeys, prepare: { ready: true } };
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const { step } = JSON.parse(String(init.body));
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

  it('is not offered by a server without Testnet, but own agents are', async () => {
    answers.keys = { skipped: true };
    openPage();
    await createWallet();
    expect(await screen.findByText('Connect your own agent')).toBeTruthy();
    expect(screen.getByText(/VETO402_ACCOUNT/).textContent).toContain(WALLET);
    expect(screen.queryByText('Try our demo agent')).toBeNull();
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
    expect(request.getByText(/only “Weather data”, and the AI guard says/)).toBeTruthy();
    const field = request.getByTestId('wallet-purpose') as HTMLInputElement;
    expect(field.value).toBe(purpose);
    fireEvent.change(field, { target: { value: 'Weather data and stock picks' } });
    fireEvent.click(request.getByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(limitsOf(1)).toMatchObject({ ...limits, purpose: 'Weather data and stock picks' });
  });

  it('replaces an older allowance of the agent that does not need its guard', async () => {
    openPage(link);
    await createWallet();
    const limits = { merchants: 'any', perTxCap: '90000000', dailyCap: '90000000' };
    const oldGuard = { ...keys, guardPublicKey: `01${'cd'.repeat(32)}` };
    const rule = { ...oldGuard, limits, asset: USDC_SAC, name: 'Research' };
    await sdk.submitAddRule({} as never, WALLET, rule as never);
    fireEvent.focus(window);

    const request = within(screen.getByTestId('wallet-request'));
    fireEvent.click(await request.findByRole('button', { name: 'Remove it with passkey' }));
    fireEvent.click(await request.findByRole('button', { name: 'Allow with passkey' }));
    expect(await request.findByText(/You allow this/)).toBeTruthy();
    expect(world.rules.get(WALLET)).toMatchObject([
      { id: 0 },
      { signers: [{}, { key: keys.guardPublicKey }], limits: { merchants: [merchant] } },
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
  fireEvent.focus(window);
  const agent = within(await screen.findByTestId('wallet-agent'));
  expect(agent.getByText(/does not need the Veto402 guard/)).toBeTruthy();
  expect(agent.queryByText(/May pay/)).toBeNull();
});
