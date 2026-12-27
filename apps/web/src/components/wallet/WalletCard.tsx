'use client';

import { useState } from 'react';
import { formatAmount, formatXlm, shortAddress } from '@/lib/format';
import { CopyButton, TxLink, inputClass, quietButton } from '../ui';
import type { WalletView } from './useWallet';

/** The money in the wallet, and what its owner can do with it. */
export function WalletCard({
  wallet,
  disabled,
  onSend,
  onAddUsdc,
  onSignOut,
}: {
  wallet: WalletView;
  disabled: boolean;
  onSend: (payment: { payTo: string; amount: string; symbol: 'XLM' | 'USDC' }) => Promise<boolean>;
  onAddUsdc: () => void;
  onSignOut: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [payTo, setPayTo] = useState('');
  const [amount, setAmount] = useState('');
  const [symbol, setSymbol] = useState<'XLM' | 'USDC'>('XLM');

  return (
    <section className="rounded-[6px] border border-line bg-panel p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-white">Your wallet</h2>
        <span className="font-mono text-xs">
          <TxLink href={`https://stellar.expert/explorer/testnet/contract/${wallet.contractId}`}>
            {shortAddress(wallet.contractId)}
          </TxLink>
        </span>
      </div>
      <div
        data-testid="wallet-balance"
        className="veto-display mt-4 text-[34px] leading-none text-white tabular-nums"
      >
        {formatXlm(wallet.xlm)}
      </div>
      <div className="mt-2 text-sm text-silver tabular-nums">{formatAmount(wallet.usdc, 'USDC')}</div>
      <p className="mt-4 text-[13px] leading-relaxed text-muted">
        This is OpenZeppelin&apos;s smart account, unchanged, on Stellar Testnet. Your passkey is its
        only owner.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className={quietButton}
          aria-expanded={sending}
          onClick={() => setSending(!sending)}
        >
          Send
        </button>
        <CopyButton text={wallet.contractId}>Copy address</CopyButton>
        <button type="button" className={quietButton} disabled={disabled} onClick={onAddUsdc}>
          Add 5 test USDC
        </button>
        <button type="button" className={quietButton} disabled={disabled} onClick={onSignOut}>
          Sign out
        </button>
      </div>
      {sending && (
        <form
          className="mt-4 grid grid-cols-[1fr_auto] items-end gap-3 border-t border-line pt-4 text-muted"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!(await onSend({ payTo: payTo.trim(), amount, symbol }))) return;
            setSending(false);
            setPayTo('');
            setAmount('');
          }}
        >
          <label className="col-span-2 block text-xs">
            Send to
            <input
              required
              placeholder="G… or C…"
              className={inputClass}
              value={payTo}
              onChange={(e) => setPayTo(e.target.value)}
            />
          </label>
          <label className="block text-xs">
            Amount
            <input
              required
              inputMode="decimal"
              className={inputClass}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <select
            aria-label="Asset"
            className={inputClass}
            value={symbol}
            onChange={(e) => setSymbol(e.target.value as 'XLM' | 'USDC')}
          >
            <option>XLM</option>
            <option>USDC</option>
          </select>
          <button type="submit" disabled={disabled} className={`${quietButton} col-span-2`}>
            Send with passkey
          </button>
        </form>
      )}
    </section>
  );
}
