'use client';

import { useEffect, useState } from 'react';
import { formatAmount, formatXlm, reason, toDecimal, toUnits } from '@/lib/format';
import { Panel, inputClass, quietButton } from '../ui';
import { Deposit } from './Deposit';

/** Stays outside the wallet for network fees. It is enough for dozens of changes. */
const KEEP = 20_000_000n;
const ONE_XLM = '10000000';

/** Turns XLM that somebody sent to the owner's fee account into money in the wallet. */
export function AddMoney({
  address,
  arrived,
  disabled,
  quote,
  onAdd,
}: {
  address: string;
  /** XLM that can leave the fee account, or undefined until it is known. */
  arrived: string | undefined;
  disabled: boolean;
  /** How much USDC some XLM is worth right now. */
  quote: (xlm: string) => Promise<string>;
  onAdd: (xlm: string, as: 'USDC' | 'XLM') => void;
}) {
  const spare = BigInt(arrived ?? 0) - KEEP;
  const hasMoney = spare > 0n;
  const [typed, setTyped] = useState<string>();
  const [price, setPrice] = useState<string>();
  const [problem, setProblem] = useState('');
  const amount = typed ?? toDecimal(hasMoney ? spare : 0n);

  useEffect(() => {
    if (hasMoney) quote(ONE_XLM).then(setPrice, () => setPrice(undefined));
  }, [hasMoney, quote]);

  const worth = () => {
    try {
      const usdc = (toUnits(amount) * BigInt(price ?? 0)) / BigInt(ONE_XLM);
      return usdc > 0n ? `, about ${formatAmount(usdc - (usdc % 1000n), 'USDC')}` : '';
    } catch {
      return '';
    }
  };

  const add = (as: 'USDC' | 'XLM') => {
    try {
      const xlm = toUnits(amount);
      if (xlm <= 0n) throw new Error('Enter how much XLM you want to add');
      if (xlm > spare) throw new Error(`Add at most ${toDecimal(spare)} XLM. The rest pays the network fees`);
      setProblem('');
      setTyped(undefined);
      onAdd(xlm.toString(), as);
    } catch (err) {
      setProblem(reason(err));
    }
  };

  return (
    <Panel title="Add money">
      {hasMoney ? (
        <>
          <p>
            <strong className="text-silver">{formatXlm(arrived!)}</strong> arrived, but not in your
            wallet yet. Most shops want USDC. Stellar&apos;s own exchange can change it.
          </p>
          <label className="block text-xs">
            XLM to add
            <input
              className={inputClass}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
          {problem && (
            <p role="alert" className="text-xs text-[#ff9f0a]">
              {problem}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={disabled}
              onClick={() => add('USDC')}
              className="veto-btn px-4 py-2.5 text-[13px] disabled:opacity-50"
            >
              Add as USDC{worth()}
            </button>
            <button type="button" disabled={disabled} onClick={() => add('XLM')} className={quietButton}>
              Add as XLM
            </button>
          </div>
          <p className="border-t border-line pt-3">To add more, send XLM to this address:</p>
        </>
      ) : (
        <p>
          Send XLM to this address, from an exchange or another wallet. It needs no memo. When it
          arrives, you can put it into your wallet here, as USDC or as XLM.
        </p>
      )}
      <Deposit address={address} />
      <p className="text-xs">
        This is the account that pays the network fees of your changes. It now has{' '}
        {arrived === undefined ? '…' : formatXlm(arrived)} for that.
      </p>
    </Panel>
  );
}
