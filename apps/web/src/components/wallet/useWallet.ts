'use client';

import { useCallback, useEffect, useState } from 'react';
import type * as PasskeySdk from '@veto402/sdk/passkey';
import type * as AccountSdk from '@veto402/sdk/smart-account';
import type { PasskeyOwner } from '@veto402/sdk/passkey';
import type { NetworkName, SmartAccountSnapshot, SubmittedTx } from '@veto402/sdk/smart-account';
import { reason } from '@/lib/format';

export type Sdk = typeof AccountSdk & typeof PasskeySdk;

export interface WalletView extends SmartAccountSnapshot {
  xlm: string;
  usdc: string;
}

/** Something that happened, and the transaction that proves it. */
export interface WalletEvent {
  text: string;
  url?: string;
  refused?: boolean;
}

/** What is going on, in words for the visitor. */
export interface Activity {
  text: string;
  hint?: string;
  /** While a new wallet is made: how many of its steps are done. */
  done?: number;
  /** Whether the wallet's star takes the place of the fingerprint. */
  star?: boolean;
}

/** What the visitor reads while their wallet is made. Each text appears when its step starts. */
const NEW_WALLET = {
  touch: {
    text: 'One touch. No\u00a0seed\u00a0phrase.',
    hint: 'Confirm with your fingerprint, face or device PIN.',
    done: 0,
  },
  key: {
    text: 'That touch is now your key',
    hint: 'The wallet it opens is about 15 seconds away.',
    done: 1,
  },
  ledger: {
    text: 'Placing your wallet among the stars',
    hint: 'Stellar is writing it into the ledger, where anyone can check it.',
    done: 2,
    star: true,
  },
  money: {
    text: 'Slipping 10,000\u00a0XLM into its pocket',
    hint: 'It is free test money, so be generous.',
    done: 3,
    star: true,
  },
} satisfies Record<string, Activity>;
/** On Mainnet, nobody slips money into it. */
export const newWalletSteps = (network: NetworkName) =>
  Object.keys(NEW_WALLET).length - (network === 'mainnet' ? 1 : 0);

const OPENING: Activity = {
  text: 'Welcome back',
  hint: 'Finding your wallet among the stars.',
  star: true,
};

/** The passkey is the same on both networks. */
const OWNER_STORAGE = 'veto402:wallet';
const EVENT_STORAGE = {
  testnet: 'veto402:wallet-events',
  mainnet: 'veto402:wallet-events:mainnet',
} satisfies Record<NetworkName, string>;
const MAX_EVENTS = 20;

/** A new wallet costs about 0.2 XLM on Mainnet, and allowing the first agent about the same. */
const ENOUGH_FOR_A_WALLET = 10_000_000n;
const LOOK_FOR_MONEY_EVERY_MS = 4000;

async function readWallet(
  sdk: Sdk,
  { contractId, network }: PasskeyOwner
): Promise<WalletView | undefined> {
  const account = await sdk.readSmartAccount(contractId, network);
  if (!account) return undefined;
  const assets = sdk.NETWORKS[network];
  const [xlm, usdc] = await Promise.all(
    [assets.xlm, assets.usdc].map((asset) => sdk.readTokenBalance(contractId, asset, network))
  );
  return { ...account, xlm: xlm!, usdc: usdc! };
}

/**
 * A browser never tells the public key of a passkey again, but every wallet on the ledger does. So
 * the passkey also gets a free wallet on Testnet while the one on Mainnet waits for money. Without
 * it, nobody could open that wallet on another device, or get at the money that was sent for it.
 */
async function keepKeyOnTestnet(sdk: Sdk, owner: PasskeyOwner): Promise<void> {
  const twin = owner.on('testnet');
  if (await sdk.readSmartAccount(twin.contractId, 'testnet')) return;
  await sdk.fundWithFriendbot(twin.payer.publicKey());
  await sdk.createSmartAccount(twin, twin.salt);
  await sdk.fundWithFriendbot(twin.contractId);
}

/**
 * The visitor's wallet on one network. Only their passkey can change it, and everything shown is on
 * the ledger.
 */
export function useWallet(network: NetworkName) {
  const [sdk, setSdk] = useState<Sdk>();
  const [owner, setOwner] = useState<PasskeyOwner>();
  const [wallet, setWallet] = useState<WalletView>();
  /** Whether this browser has opened a wallet before. Known sooner than the wallet itself. */
  const [known, setKnown] = useState(false);
  /** Real XLM outside the wallet, at the account that pays the owner's network fees. */
  const [arrived, setArrived] = useState<string>();
  const [events, setEvents] = useState<WalletEvent[]>([]);
  /** The latest event, until the visitor does something else. */
  const [notice, setNotice] = useState<WalletEvent>();
  const [busy, setBusy] = useState<Activity>();
  const [error, setError] = useState('');

  const dismiss = () => {
    setError('');
    setNotice(undefined);
  };

  /** Runs one action. Shows `activity` meanwhile, and the reason if it fails. */
  const attempt = useCallback(async (activity: Activity | undefined, work: () => Promise<void>) => {
    setBusy(activity);
    dismiss();
    try {
      await work();
      return true;
    } catch (err) {
      const cancelled = err instanceof DOMException && err.name === 'NotAllowedError';
      setError(cancelled ? 'No passkey was used, so nothing has changed.' : reason(err));
      return false;
    } finally {
      setBusy(undefined);
    }
  }, []);

  const record = useCallback(
    (event: WalletEvent) => {
      setNotice(event);
      setEvents((all) => {
        const latest = [event, ...all].slice(0, MAX_EVENTS);
        localStorage.setItem(EVENT_STORAGE[network], JSON.stringify(latest));
        return latest;
      });
    },
    [network]
  );

  const countArrived = useCallback(async () => {
    if (network !== 'mainnet' || !sdk || !owner) return;
    setArrived((await sdk.readSpendableXlm(owner.payer.publicKey(), network)) ?? '0');
  }, [network, sdk, owner]);

  const refresh = useCallback(async () => {
    if (!sdk || !owner) return;
    const [now] = await Promise.all([readWallet(sdk, owner), countArrived()]);
    setWallet(now);
  }, [sdk, owner, countArrived]);

  useEffect(() => {
    const saved = localStorage.getItem(OWNER_STORAGE);
    setKnown(Boolean(saved));
    void attempt(saved ? OPENING : undefined, async () => {
      const [account, passkey] = await Promise.all([
        import('@veto402/sdk/smart-account'),
        import('@veto402/sdk/passkey'),
      ]);
      const lib = { ...account, ...passkey };
      setSdk(lib);
      if (!saved) return;
      const me = lib.PasskeyOwner.fromJSON(JSON.parse(saved), network);
      setOwner(me);
      setEvents(JSON.parse(localStorage.getItem(EVENT_STORAGE[network]) ?? '[]'));
      setWallet(await readWallet(lib, me));
    });
  }, [attempt, network]);

  // An agent elsewhere may have paid while the visitor was in another window.
  useEffect(() => {
    const onFocus = () => void refresh().catch(() => undefined);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  useEffect(() => {
    if (network !== 'mainnet') return;
    const look = () => {
      if (!document.hidden) void countArrived().catch(() => undefined);
    };
    look();
    const timer = setInterval(look, LOOK_FOR_MONEY_EVERY_MS);
    return () => clearInterval(timer);
  }, [network, countArrived]);

  const remember = (me: PasskeyOwner) => {
    localStorage.setItem(OWNER_STORAGE, JSON.stringify(me));
    setOwner(me);
    setKnown(true);
  };

  /**
   * Also finishes a wallet whose creation was interrupted after the passkey was made. On Mainnet it
   * stops there until the visitor has sent the money for it.
   */
  const create = () =>
    attempt(owner ? NEW_WALLET.key : NEW_WALLET.touch, async () => {
      const lib = sdk!;
      const now = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
      const me = owner ?? (await lib.PasskeyOwner.register(`Veto402 wallet, ${now}`, network));
      remember(me);
      setBusy(NEW_WALLET.key);
      const isFree = network === 'testnet';
      const existing = await readWallet(lib, me);
      if (!existing && !isFree) {
        const xlm = await lib.readSpendableXlm(me.payer.publicKey(), network);
        setArrived(xlm ?? '0');
        if (BigInt(xlm ?? 0) < ENOUGH_FOR_A_WALLET) {
          void keepKeyOnTestnet(lib, me).catch(() => undefined); // It works without, in this browser.
          return;
        }
      }
      const deploy = async () => {
        if (existing) return;
        if (isFree) await lib.fundWithFriendbot(me.payer.publicKey());
        setBusy(NEW_WALLET.ledger);
        const { txHash } = await lib.createSmartAccount(me, me.salt);
        record({ text: 'Created the wallet.', url: lib.explorerTxUrl(txHash, network) });
        if (isFree) setBusy(NEW_WALLET.money);
      };
      const fill = async () => {
        if (isFree && (!existing || existing.xlm === '0')) await lib.fundWithFriendbot(me.contractId);
      };
      await Promise.all([deploy(), fill()]);
      setWallet(await readWallet(lib, me));
    });

  const isPaidFor = BigInt(arrived ?? 0) >= ENOUGH_FOR_A_WALLET;
  const isWaiting = Boolean(owner) && !wallet && !busy && !error;
  useEffect(() => {
    if (isPaidFor && isWaiting) void create();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the money starts this
  }, [isPaidFor, isWaiting]);

  const close = () => {
    localStorage.removeItem(OWNER_STORAGE);
    for (const key of Object.values(EVENT_STORAGE)) localStorage.removeItem(key);
    setOwner(undefined);
    setKnown(false);
    setWallet(undefined);
    setArrived(undefined);
    setEvents([]);
    dismiss();
  };

  const open = () =>
    attempt(OPENING, async () => {
      const found = await sdk!.PasskeyOwner.find(network);
      if (found.contractId !== owner?.contractId) close();
      remember(found);
      setWallet(await readWallet(sdk!, found));
    });

  /** A change that the owner confirms with their passkey. `done` describes it afterwards. */
  const change = <T extends SubmittedTx>(
    label: string,
    done: string | ((tx: T) => string),
    work: () => Promise<T>
  ) =>
    attempt({ text: label }, async () => {
      const tx = await work();
      await refresh().catch(() => undefined); // The change was made, even if it cannot be shown.
      const text = typeof done === 'string' ? done : done(tx);
      record({ text, url: sdk!.explorerTxUrl(tx.txHash, network) });
    });

  const quote = useCallback((xlm: string) => sdk!.quoteUsdc(xlm, network), [sdk, network]);

  return {
    sdk,
    owner,
    known,
    wallet,
    arrived,
    events,
    notice,
    busy,
    error,
    attempt,
    dismiss,
    record,
    refresh,
    create,
    open,
    close,
    change,
    quote,
  };
}
