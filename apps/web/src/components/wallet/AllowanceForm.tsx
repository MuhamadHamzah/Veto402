'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { PaymentLimits } from '@veto402/sdk/smart-account';
import { parseLimits, reason, shortAddress, toDecimal } from '@/lib/format';
import { LimitFields, inputClass, quietButton } from '../ui';

const ADDRESS = /^[GC][A-Z2-7]{55}$/;

// As in the SDK, which this file must not load before the visitor needs it.
const MAX_PURPOSE_CHARS = 200;

/** What an agent may pay: for what, to which shops, how much per payment and how much per day. */
export function AllowanceForm({
  asset,
  initial,
  shopNames,
  disabled,
  submitLabel,
  onSubmit,
  children,
}: {
  asset: string;
  initial: PaymentLimits;
  /** Names of shops that this site knows, by address. */
  shopNames: Record<string, string>;
  disabled: boolean;
  submitLabel: string;
  onSubmit: (limits: PaymentLimits) => void;
  children?: ReactNode;
}) {
  const { sites = {} } = initial;
  const [items, setItems] = useState(initial.items ?? []);
  const [shops, setShops] = useState(initial.merchants === 'any' ? [] : initial.merchants);
  const [anyShop, setAnyShop] = useState(initial.merchants === 'any');
  const [newShop, setNewShop] = useState('');
  const [purpose, setPurpose] = useState(initial.purpose ?? '');
  const [limits, setLimits] = useState({
    perTx: toDecimal(initial.perTxCap),
    daily: toDecimal(initial.dailyCap),
  });
  const [problem, setProblem] = useState('');

  const addShop = (): string[] => {
    const shop = newShop.trim();
    if (!shop) return shops;
    if (!ADDRESS.test(shop)) {
      throw new Error('A shop address starts with G or C and has 56 characters');
    }
    const all = [...new Set([...shops, shop])];
    setShops(all);
    setNewShop('');
    return all;
  };

  /** Shows what is wrong with the form instead of failing. */
  const attempt = (work: () => void) => {
    try {
      setProblem('');
      work();
    } catch (err) {
      setProblem(reason(err));
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    attempt(() => {
      const caps = parseLimits(limits);
      if (caps.perTxCap === '0') throw new Error('The limit per payment must be more than 0');
      const merchants = anyShop ? 'any' : addShop();
      if (!merchants.length) throw new Error('Add a shop first, or allow any shop');
      onSubmit({ merchants, ...caps, ...(purpose.trim() && { purpose, sites, items }) });
    });
  };

  const row =
    'flex items-center justify-between gap-3 rounded border border-line bg-canvas py-1.5 pl-2.5 pr-1.5';
  const removeButton = (what: string, onClick: () => void) => (
    <button
      type="button"
      aria-label={`Remove ${what}`}
      onClick={onClick}
      className="shrink-0 rounded p-1 text-muted hover:text-white"
    >
      <X className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <form onSubmit={submit} className="space-y-3">
      {children}
      <label className="block">
        <span className="text-xs">What it may buy, in your own words</span>
        <input
          data-testid="wallet-purpose"
          maxLength={MAX_PURPOSE_CHARS}
          placeholder="For example: weather data for Jakarta"
          className={inputClass}
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
        />
        <span className="mt-1 block text-xs">
          Your sentence is stored in the contract. The AI guard signs only purchases that fit it, and
          nothing is paid without its signature. Write in English, and only what is allowed.
          {!purpose.trim() && (
            <span className="text-[#ffb340]">
              {' '}
              Without a sentence, the agent may buy anything within the limits below.
            </span>
          )}
        </span>
      </label>
      {items.length > 0 && purpose.trim() && (
        <div>
          <span className="text-xs">And these items, which you allowed yourself</span>
          <ul className="mt-1 space-y-1.5">
            {items.map((item) => (
              <li key={item.id} className={row}>
                <span className="min-w-0 truncate text-xs text-silver" title={item.name}>
                  {item.name}
                </span>
                {removeButton(item.name, () => setItems(items.filter((other) => other !== item)))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!anyShop && (
        <div>
          <span className="text-xs">Shops it may pay</span>
          <ul className="mt-1 space-y-1.5">
            {shops.map((shop) => {
              const name = shopNames[shop] ?? sites[shop];
              return (
                <li key={shop} className={row}>
                  <span className="min-w-0 truncate text-xs text-silver" title={shop}>
                    {name && (
                      <span className={`mr-2 inline-block ${shopNames[shop] ? 'first-letter:uppercase' : ''}`}>
                        {name}
                      </span>
                    )}
                    <span className="font-mono">{name ? shortAddress(shop) : shop}</span>
                  </span>
                  {removeButton(`shop ${shortAddress(shop)}`, () =>
                    setShops(shops.filter((other) => other !== shop))
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-1.5 flex items-end gap-2">
            <input
              aria-label="Address of another shop"
              placeholder="Add a shop: G… or C…"
              className={inputClass}
              value={newShop}
              onChange={(e) => setNewShop(e.target.value)}
            />
            <button
              type="button"
              disabled={!newShop.trim()}
              className={quietButton}
              onClick={() => attempt(addShop)}
            >
              Add
            </button>
          </div>
        </div>
      )}
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          checked={anyShop}
          onChange={(e) => setAnyShop(e.target.checked)}
          className="mt-0.5 accent-[#30d158]"
        />
        <span>
          Any shop. If the agent and the AI guard are both fooled, only the limits below protect you.
        </span>
      </label>
      <div className="grid grid-cols-2 gap-3">
        <LimitFields asset={asset} value={limits} onChange={setLimits} />
      </div>
      {problem && (
        <p role="alert" className="text-xs text-[#ff9f0a]">
          {problem}
        </p>
      )}
      <button
        type="submit"
        disabled={disabled}
        className="veto-btn px-5 py-3 text-[13px] disabled:opacity-50"
      >
        {submitLabel}
      </button>
    </form>
  );
}
