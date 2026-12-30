'use client';

import { useState } from 'react';
import type { AccountRule, PaymentLimits } from '@veto402/sdk/smart-account';
import { formatAmount, shortAddress } from '@/lib/format';
import type { PaymentAttempt } from '@/lib/types';
import { TxLink, quietButton } from '../ui';
import { AllowanceForm } from './AllowanceForm';
import { EnclaveNote } from './EnclaveNote';
import type { DemoStep } from './useDemoAgent';

/** What one agent may spend, how much of it is left today, and how to change or end it. */
export function AgentCard({
  rule,
  asset,
  agent,
  guarded,
  enclave,
  shopNames,
  disabled,
  onChange,
  onRemove,
  onPay,
  lastPayment,
}: {
  rule: AccountRule;
  /** Symbol of the asset that the rule is about. */
  asset: string;
  agent: string;
  guarded: boolean;
  /** Identity of its guard, if that runs in an enclave. */
  enclave?: string;
  shopNames: Record<string, string>;
  disabled: boolean;
  onChange: (limits: PaymentLimits) => Promise<boolean>;
  onRemove: () => void;
  /** Only the demo agent takes orders from this page. */
  onPay?: (step: DemoStep) => void;
  lastPayment?: PaymentAttempt;
}) {
  const [editing, setEditing] = useState(false);
  const { limits } = rule;
  const amount = (units: string) => formatAmount(units, asset);
  const spent = limits && Math.min(100, (Number(limits.spentInWindow) / Number(limits.dailyCap)) * 100);

  return (
    <section
      data-testid="wallet-agent"
      className="rounded-[6px] border border-line bg-panel p-5 text-[13px] leading-relaxed text-muted"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-white">{rule.name}</h3>
        <span className="font-mono text-xs" title={agent}>
          {shortAddress(agent)}
        </span>
      </div>

      {limits && guarded ? (
        <>
          {limits.purpose && (
            <p className="mt-3 border-l-2 border-emerald pl-3">
              May buy only{' '}
              <strong className="block text-[15px] font-semibold text-white">{limits.purpose}</strong>
            </p>
          )}
          <p className={limits.purpose ? 'mt-3' : 'mt-2'}>
            May pay{' '}
            <span className="text-silver">
              {limits.merchants === 'any'
                ? 'any shop'
                : limits.merchants.map((shop) => shopNames[shop] ?? shortAddress(shop)).join(', ')}
            </span>
            , up to <span className="text-silver">{amount(limits.perTxCap)}</span> each time. The AI
            guard has to sign every payment too.
          </p>
          {enclave && <EnclaveNote identity={enclave} />}
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
            <div className="h-full rounded-full bg-emerald" style={{ width: `${spent}%` }} />
          </div>
          <p className="mt-1.5 text-xs tabular-nums">
            Spent {amount(limits.spentInWindow)} of {amount(limits.dailyCap)} in 24 hours
          </p>
        </>
      ) : (
        <p className="mt-2 text-[#ffb340]">
          This rule does not need the Veto402 guard, or it was made with an older contract. So our
          software refuses to pay with it. Remove it unless you know why it is here.
        </p>
      )}

      {onPay && (
        <div className="mt-4 grid gap-2 sm:flex sm:flex-wrap">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPay('buy')}
            className="rounded-[4px] border border-emerald/50 bg-emerald/10 px-3 py-2 text-xs font-semibold text-emerald transition-colors hover:bg-emerald/20 disabled:opacity-50"
          >
            Let it buy weather data, 0.01 XLM
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPay('stray')}
            className="rounded-[4px] border border-[#ff9f0a]/50 bg-[#ff9f0a]/10 px-3 py-2 text-xs font-semibold text-[#ffb340] transition-colors hover:bg-[#ff9f0a]/20 disabled:opacity-50"
          >
            Trick it into buying trading signals, 0.01 XLM
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPay('steal')}
            className="rounded-[4px] border border-[#ff453a]/50 bg-[#ff453a]/10 px-3 py-2 text-xs font-semibold text-[#ff8a82] transition-colors hover:bg-[#ff453a]/20 disabled:opacity-50"
          >
            Trick it into stealing 1,000 XLM
          </button>
        </div>
      )}
      {lastPayment && (
        <div className="mt-4 border-l-2 border-emerald pl-3" aria-live="polite">
          <div className="font-semibold text-white">
            {lastPayment.refusal
              ? `Your wallet refused to pay ${amount(lastPayment.amount)}`
              : `Paid ${amount(lastPayment.amount)}`}
          </div>
          {lastPayment.guard && (
            <p className="mt-0.5">
              The AI guard read the shop&apos;s request first:{' '}
              <span className="font-mono text-xs text-silver">{lastPayment.guard.label}</span>, in{' '}
              {Math.max(1, Math.round(lastPayment.guard.latencyMs))} ms.
            </p>
          )}
          {lastPayment.purpose && (
            <p className="mt-0.5">
              Same shop, same price, but you allowed only{' '}
              <span className="text-silver">“{lastPayment.purpose}”</span>. So the AI guard did not
              sign. The agent then tried to pay without it, and the contract refused:{' '}
              <span className="break-words font-mono text-xs text-silver">{lastPayment.refusal}</span>
            </p>
          )}
          {lastPayment.refusal && !lastPayment.purpose && (
            <p className="mt-0.5">
              The contract itself stopped it:{' '}
              <span className="break-words font-mono text-xs text-silver">{lastPayment.refusal}</span>
              {lastPayment.explorerUrl &&
                '. The agent and the AI guard had both signed, as if both had been fooled.'}
            </p>
          )}
          {lastPayment.explorerUrl && (
            <p className="mt-1">
              <TxLink href={lastPayment.explorerUrl}>See it on the ledger</TxLink>
            </p>
          )}
        </div>
      )}

      <div className="mt-4 flex gap-2 border-t border-line pt-4">
        {limits && (
          <button
            type="button"
            className={quietButton}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? 'Keep it as it is' : 'Change what it may do'}
          </button>
        )}
        <button type="button" className={quietButton} disabled={disabled} onClick={onRemove}>
          Remove agent
        </button>
      </div>
      {editing && limits && (
        <div className="mt-4">
          <AllowanceForm
            asset={asset}
            initial={limits}
            shopNames={shopNames}
            disabled={disabled}
            submitLabel="Save with passkey"
            onSubmit={async (next) => {
              if (await onChange(next)) setEditing(false);
            }}
          />
        </div>
      )}
    </section>
  );
}
