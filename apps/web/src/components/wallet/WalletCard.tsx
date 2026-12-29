'use client';

import { useState } from 'react';
import { formatAmount, formatXlm, shortAddress } from '@/lib/format';
import { CopyButton, TxLink, inputClass, quietButton } from '../ui';
import { RealMoney } from './RealMoney';
import { WalletStar } from './WalletStar';
import type { WalletView } from './useWallet';

/** The money in the wallet, and what its owner can do with it. */
export function WalletCard({
  wallet,
  explorerUrl,
  disabled,
  onSend,
  onAddUsdc,
  onSignOut,
}: {
  wallet: WalletView;
  explorerUrl: string;
  disabled: boolean;
  onSend: (payment: { payTo: string; amount: string; symbol: 'XLM' | 'USDC' }) => Promise<boolean>;
  /** Missing where USDC is not free. */
  onAddUsdc?: () => void;
  onSignOut: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [payTo, setPayTo] = useState('');
  const [amount, setAmount] = useState('');
  const isReal = wallet.network === 'mainnet';
  const [symbol, setSymbol] = useState<'XLM' | 'USDC'>(isReal ? 'USDC' : 'XLM');
  const balances = [formatXlm(wallet.xlm), formatAmount(wallet.usdc, 'USDC')];
  // Shops take USDC when the money is real.
  if (isReal) balances.reverse();

  return (
    <section className="rounded-[6px] border border-line bg-panel p-5">
      <div className="flex items-center gap-3">
        <WalletStar address={wallet.contractId} className="h-9 w-9 shrink-0" />
        <h2 className="flex-1 text-[15px] font-semibold text-white">Your wallet</h2>
        <span className="font-mono text-xs">
          <TxLink href={`${explorerUrl}/contract/${wallet.contractId}`}>
            {shortAddress(wallet.contractId)}
          </TxLink>
        </span>
      </div>
      <div
        data-testid="wallet-balance"
        className="veto-display mt-4 text-[34px] leading-none text-white tabular-nums"
      >
        {balances[0]}
      </div>
      <div className="mt-2 text-sm text-silver tabular-nums">{balances[1]}</div>
      <p className="mt-4 text-[13px] leading-relaxed text-muted">
        This is OpenZeppelin&apos;s smart account, unchanged, on Stellar{' '}
        {isReal ? 'Mainnet' : 'Testnet'}. Your passkey is its only owner.
      </p>
      {isReal && <RealMoney className="mt-3" />}
      <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <button
          type="button"
          className={quietButton}
          aria-expanded={sending}
          onClick={() => setSending(!sending)}
        >
          Send
        </button>
        <CopyButton text={wallet.contractId}>Copy address</CopyButton>
        {onAddUsdc && (
          <button type="button" className={quietButton} disabled={disabled} onClick={onAddUsdc}>
            Add 5 test USDC
          </button>
        )}
        <button type="button" className={quietButton} disabled={disabled} onClick={onSignOut}>
          Sign out
        </button>
      </div>
      {sending && (
        <form
          className="mt-4 space-y-3 border-t border-line pt-4 text-xs text-muted"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!(await onSend({ payTo: payTo.trim(), amount, symbol }))) return;
            setSending(false);
            setPayTo('');
            setAmount('');
          }}
        >
          <label className="block">
            Send to
            <input
              required
              placeholder="G… or C…"
              className={inputClass}
              value={payTo}
              onChange={(e) => setPayTo(e.target.value)}
            />
          </label>
          <div>
            <label htmlFor="send-amount">Amount</label>
            <div className="flex gap-3">
              <input
                id="send-amount"
                required
                inputMode="decimal"
                className={inputClass}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <select
                aria-label="Asset"
                className={`${inputClass} max-w-20`}
                value={symbol}
                onChange={(e) => setSymbol(e.target.value as 'XLM' | 'USDC')}
              >
                <option>XLM</option>
                <option>USDC</option>
              </select>
            </div>
          </div>
          <button type="submit" disabled={disabled} className={`${quietButton} w-full`}>
            Send with passkey
          </button>
        </form>
      )}
    </section>
  );
}
