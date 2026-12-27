'use client';

import { useCallback, useEffect, useState } from 'react';
import type * as PasskeySdk from '@veto402/sdk/passkey';
import type * as AccountSdk from '@veto402/sdk/smart-account';
import type { PasskeyOwner } from '@veto402/sdk/passkey';
import type { SmartAccountSnapshot, SubmittedTx } from '@veto402/sdk/smart-account';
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

const OWNER_STORAGE = 'veto402:wallet';
const EVENT_STORAGE = 'veto402:wallet-events';
const MAX_EVENTS = 20;

async function readWallet(sdk: Sdk, contractId: string): Promise<WalletView | undefined> {
  const account = await sdk.readSmartAccount(contractId);
  if (!account) return undefined;
  const [xlm, usdc] = await Promise.all(
    [sdk.XLM_SAC, sdk.USDC_SAC].map((asset) => sdk.readTokenBalance(contractId, asset))
  );
  return { ...account, xlm: xlm!, usdc: usdc! };
}

/** The visitor's wallet. Only their passkey can change it, and everything shown is on the ledger. */
export function useWallet() {
  const [sdk, setSdk] = useState<Sdk>();
  const [owner, setOwner] = useState<PasskeyOwner>();
  const [wallet, setWallet] = useState<WalletView>();
  /** Whether this browser has opened a wallet before. Known sooner than the wallet itself. */
  const [known, setKnown] = useState(false);
  const [events, setEvents] = useState<WalletEvent[]>([]);
  /** The latest event, until the visitor does something else. */
  const [notice, setNotice] = useState<WalletEvent>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const dismiss = () => {
    setError('');
    setNotice(undefined);
  };

  /** Runs one action. Shows `label` meanwhile, and the reason if it fails. */
  const attempt = useCallback(async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    dismiss();
    try {
      await work();
      return true;
    } catch (err) {
      const cancelled = err instanceof DOMException && err.name === 'NotAllowedError';
      setError(cancelled ? 'No passkey was used, so nothing has changed.' : reason(err));
      return false;
    } finally {
      setBusy('');
    }
  }, []);

  const record = useCallback((event: WalletEvent) => {
    setNotice(event);
    setEvents((all) => {
      const latest = [event, ...all].slice(0, MAX_EVENTS);
      localStorage.setItem(EVENT_STORAGE, JSON.stringify(latest));
      return latest;
    });
  }, []);

  const refresh = useCallback(async () => {
    if (sdk && owner) setWallet(await readWallet(sdk, owner.contractId));
  }, [sdk, owner]);

  useEffect(() => {
    const saved = localStorage.getItem(OWNER_STORAGE);
    setKnown(Boolean(saved));
    void attempt(saved ? 'Opening your wallet' : '', async () => {
      const [account, passkey] = await Promise.all([
        import('@veto402/sdk/smart-account'),
        import('@veto402/sdk/passkey'),
      ]);
      const lib = { ...account, ...passkey };
      setSdk(lib);
      if (!saved) return;
      const me = lib.PasskeyOwner.fromJSON(JSON.parse(saved));
      setOwner(me);
      setEvents(JSON.parse(localStorage.getItem(EVENT_STORAGE) ?? '[]'));
      setWallet(await readWallet(lib, me.contractId));
    });
  }, [attempt]);

  // An agent elsewhere may have paid while the visitor was in another window.
  useEffect(() => {
    const onFocus = () => void refresh().catch(() => undefined);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const remember = (me: PasskeyOwner) => {
    localStorage.setItem(OWNER_STORAGE, JSON.stringify(me));
    setOwner(me);
    setKnown(true);
  };

  /** Also finishes a wallet whose creation was interrupted after the passkey was made. */
  const create = () =>
    attempt('Creating your wallet on Stellar Testnet. This takes 10 to 20 seconds.', async () => {
      const lib = sdk!;
      const now = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
      const me = owner ?? (await lib.PasskeyOwner.register(`Veto402 wallet, ${now}`));
      remember(me);
      const existing = await readWallet(lib, me.contractId);
      const deploy = async () => {
        if (existing) return;
        await lib.fundWithFriendbot(me.payer.publicKey());
        const { txHash } = await lib.createSmartAccount(me, me.salt);
        record({ text: 'Created the wallet.', url: lib.explorerTxUrl(txHash) });
      };
      const fill = async () => {
        if (!existing || existing.xlm === '0') await lib.fundWithFriendbot(me.contractId);
      };
      await Promise.all([deploy(), fill()]);
      setWallet(await readWallet(lib, me.contractId));
    });

  const close = () => {
    localStorage.removeItem(OWNER_STORAGE);
    localStorage.removeItem(EVENT_STORAGE);
    setOwner(undefined);
    setKnown(false);
    setWallet(undefined);
    setEvents([]);
    dismiss();
  };

  const open = () =>
    attempt('Opening your wallet', async () => {
      const found = await sdk!.PasskeyOwner.find();
      if (found.contractId !== owner?.contractId) close();
      remember(found);
      setWallet(await readWallet(sdk!, found.contractId));
    });

  /** A change that the owner confirms with their passkey. `done` describes it afterwards. */
  const change = (label: string, done: string, work: () => Promise<SubmittedTx>) =>
    attempt(label, async () => {
      const { txHash } = await work();
      await refresh().catch(() => undefined); // The change was made, even if it cannot be shown.
      record({ text: done, url: sdk!.explorerTxUrl(txHash) });
    });

  return {
    sdk,
    owner,
    known,
    wallet,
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
  };
}
