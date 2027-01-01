'use client';

import { useState } from 'react';
import type { AccountRule, PaymentLimits } from '@veto402/sdk/smart-account';
import { formatAmount, shortAddress } from '@/lib/format';
import { isTestOver } from '@/lib/guards';
import type { PaymentAttempt } from '@/lib/types';
import { TxLink, quietButton } from '../ui';
import { AllowanceForm } from './AllowanceForm';
import { EnclaveNote } from './EnclaveNote';
import type { DemoStep } from './useDemoAgent';

/** What came of an order that the visitor gave to the demo agent. */
export type DemoPayment = PaymentAttempt & { step: DemoStep };

/** The contract's answer to a payment that the guard has not signed. */
const ALONE = /#4109/;
const demoButton =
  'rounded-[4px] border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50';

/** What one agent may spend, how much of it is left today, and how to change or end it. */
export function AgentCard({
  rule,
  asset,
  agent,
  guarded,
  enclave,
  isOff,
  isDemo,
  shopNames,
  disabled,
  onChange,
  onRemove,
  onPay,
  onAllowItem,
  lastPayment,
}: {
  rule: AccountRule;
  /** Symbol of the asset that the rule is about. */
  asset: string;
  agent: string;
  guarded: boolean;
  /** Identity of its guard, if that runs in an enclave. */
  enclave?: string;
  /** Whether the machine of that guard does not answer. */
  isOff: boolean;
  isDemo: boolean;
  shopNames: Record<string, string>;
  disabled: boolean;
  onChange: (limits: PaymentLimits) => Promise<boolean>;
  onRemove: () => void;
  /** Only the demo agent takes orders from this page. */
  onPay?: (step: DemoStep) => void;
  onAllowItem: (payment: DemoPayment) => void;
  lastPayment?: DemoPayment;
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
              {limits.items && (
                <>
                  and, because you allowed it yourself,{' '}
                  <span className="text-silver">{limits.items.map(({ name }) => `“${name}”`).join(', ')}</span>
                </>
              )}
            </p>
          )}
          <p className={limits.purpose ? 'mt-3' : 'mt-2'}>
            May pay{' '}
            <span className="text-silver">
              {limits.merchants === 'any'
                ? 'any shop'
                : limits.merchants
                    .map((shop) => shopNames[shop] ?? limits.sites?.[shop] ?? shortAddress(shop))
                    .join(', ')}
            </span>
            , up to <span className="text-silver">{amount(limits.perTxCap)}</span> each time. The AI
            guard has to sign every payment too.
          </p>
          {enclave && <EnclaveNote identity={enclave} />}
          {isOff && (
            <p className="mt-2 text-[#ffb340]">
              {isTestOver() ? 'Our test with this guard is over, so it is off.' : 'The machine of this guard is off.'}{' '}
              Your money is safe, but nothing can be bought until another guard signs.{' '}
              {isDemo
                ? 'Give our demo agent an allowance again below, and a guard on our server does the work.'
                : 'Remove the two VETO402_GUARD lines from the settings of your agent and let it pay again. It then sends you a link, and you confirm once.'}
            </p>
          )}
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
            className={`${demoButton} border-emerald/50 bg-emerald/10 text-emerald hover:bg-emerald/20`}
          >
            Let it buy weather data, 0.01 XLM
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPay('doubt')}
            className={`${demoButton} border-line text-silver hover:border-white/35 hover:text-white`}
          >
            Let it buy sunset times, 0.01 XLM
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPay('stray')}
            className={`${demoButton} border-[#ff9f0a]/50 bg-[#ff9f0a]/10 text-[#ffb340] hover:bg-[#ff9f0a]/20`}
          >
            Trick it into buying trading signals, 0.01 XLM
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPay('steal')}
            className={`${demoButton} border-[#ff453a]/50 bg-[#ff453a]/10 text-[#ff8a82] hover:bg-[#ff453a]/20`}
          >
            Trick it into stealing 1,000 XLM
          </button>
        </div>
      )}
      {lastPayment && (
        <LastPayment
          payment={lastPayment}
          amount={amount(lastPayment.amount)}
          disabled={disabled}
          onAllowItem={() => onAllowItem(lastPayment)}
        />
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

/** How the last order went. If the AI guard was not sure, the owner decides here. */
function LastPayment({
  payment,
  amount,
  disabled,
  onAllowItem,
}: {
  payment: DemoPayment;
  amount: string;
  disabled: boolean;
  onAllowItem: () => void;
}) {
  const { guard, purpose, unsure, offer, refusal, explorerUrl } = payment;
  const code = <span className="break-words font-mono text-xs text-silver">{refusal}</span>;
  const goods = <span className="text-silver">“{offer?.description || offer?.path}”</span>;
  const sentence = <span className="text-silver">“{purpose}”</span>;
  return (
    <div className={`mt-4 border-l-2 pl-3 ${unsure ? 'border-[#ffb340]' : 'border-emerald'}`} aria-live="polite">
      <div className="font-semibold text-white">
        {unsure
          ? 'The AI guard asks you first. Nothing is paid yet'
          : refusal
            ? `Your wallet refused to pay ${amount}`
            : `Paid ${amount}`}
      </div>
      {guard && (
        <p className="mt-0.5">
          The AI guard read the shop&apos;s offer first:{' '}
          <span className="font-mono text-xs text-silver">{guard.label}</span>, in{' '}
          {Math.max(1, Math.round(guard.latencyMs))} ms.
        </p>
      )}
      {unsure && (
        <>
          <p className="mt-0.5">
            The shop sells {goods} for {amount}. The guard cannot tell whether that fits {sentence}.
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={onAllowItem}
            className="veto-btn mt-3 px-4 py-2.5 text-[13px] disabled:opacity-50"
          >
            Allow this item with passkey
          </button>
        </>
      )}
      {refusal && purpose && (
        <p className="mt-0.5">
          Same shop, same price. But the shop says that it sells {goods}, and you allowed only {sentence}. So
          the AI guard did not sign. The agent then tried to pay without it, and the contract refused: {code}
        </p>
      )}
      {refusal && !purpose && (
        <p className="mt-0.5">
          The contract itself stopped it: {code}
          {explorerUrl &&
            (ALONE.test(refusal)
              ? '. The agent had signed. Its guard is on another machine, and signs for nobody.'
              : '. The agent and the AI guard had both signed, as if both had been fooled.')}
        </p>
      )}
      {explorerUrl && (
        <p className="mt-1">
          <TxLink href={explorerUrl}>See it on the ledger</TxLink>
        </p>
      )}
    </div>
  );
}
