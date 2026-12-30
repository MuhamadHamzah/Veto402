'use client';

import { useState } from 'react';
import type { AccountRule, AgentKeys, NetworkName, PaymentLimits } from '@veto402/sdk/smart-account';
import { formatAmount } from '@/lib/format';
import { raiseLimits, readPaymentRequest, type PaymentRequest } from '@/lib/payment-request';
import { inputClass, quietButton } from '../ui';
import { AllowanceForm } from './AllowanceForm';
import { EnclaveNote } from './EnclaveNote';
import type { Sdk } from './useWallet';

/** An agent that asks for permission. The agent itself sends the owner the link with all this. */
export interface AgentRequest extends AgentKeys {
  wallet: string;
  payment: PaymentRequest | null;
}

/** The limits of an existing rule, or of one that was just removed. */
type Allowance = PaymentLimits & { spentInWindow: string };

export function readAgentRequest(params: URLSearchParams): AgentRequest | null {
  const [wallet, agentPublicKey, guardPublicKey] = ['wallet', 'agent', 'guard'].map((name) =>
    params.get(name)
  );
  if (!wallet || !agentPublicKey || !guardPublicKey) return null;
  return { wallet, agentPublicKey, guardPublicKey, payment: readPaymentRequest(params) };
}

const offerOf = ({ path = '', item = '' }: PaymentRequest) => ({ path, description: item });

/** Whether every key, address and text in the link is complete. The agent may have miscopied one. */
export function isIntact(
  { wallet, payment, ...keys }: AgentRequest,
  network: NetworkName,
  { guardRule, itemId }: Sdk
): boolean {
  if (payment?.id && payment.id !== itemId(payment.site, offerOf(payment))) return false;
  const merchants = [wallet, ...(payment ? [payment.merchant] : [])];
  try {
    // Reads them all
    guardRule({ ...keys, network, limits: { merchants, perTxCap: '0', dailyCap: '0' } });
    return true;
  } catch {
    return false;
  }
}

/** Whether these limits let the agent buy this item. If the AI guard has not signed, something must have changed. */
export function allowsItem({ purpose, id }: PaymentRequest, limits?: PaymentLimits): boolean {
  if (!purpose || purpose !== limits?.purpose) return true;
  return Boolean(limits.items?.some((item) => item.id === id));
}

const ONE_UNIT = '10000000';

/** What to suggest: the limits as they are, plus what the agent asks for. */
function suggest(payment: PaymentRequest | null, current?: Allowance): PaymentLimits {
  const { merchants: shops = [], purpose, sites, items } = current ?? {};
  const { merchant, site } = payment ?? {};
  return {
    merchants: shops === 'any' || !merchant ? shops : [...new Set([...shops, merchant])],
    ...raiseLimits(current, payment?.amount ?? ONE_UNIT),
    // A link cannot move a shop that the owner knows to another site.
    sites: { ...(merchant && site && { [merchant]: site }), ...sites },
    ...(purpose && { purpose, items }),
  };
}

export function ApprovalRequest({
  request: { agentPublicKey, payment },
  sdk,
  asset,
  balance,
  current,
  allowed,
  isOtherGuard,
  unguarded,
  enclave,
  agentName,
  shopNames,
  disabled,
  onAllow,
  onAddUsdc,
  onRemove,
  onClose,
}: {
  request: AgentRequest;
  sdk: Sdk;
  /** Symbol of the asset, or undefined if this page does not know it. */
  asset: string | undefined;
  /** What the wallet has of it. */
  balance: string;
  /** What the agent may already pay in this asset, or could with the guard that it had before. */
  current: Allowance | undefined;
  /** Whether `current` belongs to the guard that the agent had before. */
  isOtherGuard: boolean;
  /** Whether that includes this payment. */
  allowed: boolean;
  /** Lets the agent pay without its AI guard. The agent refuses to pay while this rule exists. */
  unguarded: AccountRule | undefined;
  /** Identity of the guard, if that runs in an enclave. */
  enclave?: string;
  /** The name that the owner gave this agent, or undefined for a new one. */
  agentName: string | undefined;
  shopNames: Record<string, string>;
  disabled: boolean;
  onAllow: (limits: PaymentLimits, name: string) => void;
  /** Missing where USDC is not free. */
  onAddUsdc?: () => void;
  onRemove: (rule: AccountRule) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(agentName ?? 'My agent');
  const [isEditing, setEditing] = useState(false);
  const shop = payment && shopNames[payment.merchant];
  const suggested = suggest(payment, current);
  const { items = [] } = suggested;
  /** The AI guard did not sign for this item, but the owner can allow just that one. */
  const canAllowItem =
    !isOtherGuard && Boolean(payment?.id) && !allowsItem(payment!, current) && items.length < sdk.MAX_ITEMS;
  const showForm = !canAllowItem || isEditing;
  const allowItem = () =>
    onAllow({ ...suggested, items: [...items, sdk.allowedItem(payment!.site, offerOf(payment!))] }, name);

  return (
    <section
      data-testid="wallet-request"
      className="rounded-[6px] border border-[#ff9f0a]/50 bg-[#ff9f0a]/[0.06] p-5 text-[13px] leading-relaxed text-muted"
    >
      <h2 className="text-[15px] font-semibold text-white">An agent asks for your permission</h2>
      {payment && (
        <>
          <p className="mt-2">
            It wants to pay{' '}
            <strong className="text-silver">
              {asset
                ? formatAmount(payment.amount, asset)
                : `${payment.amount} units of an unknown asset`}
            </strong>{' '}
            to this address{payment.site && `, which it says belongs to ${payment.site}`}:
          </p>
          <p className="mt-2 break-all font-mono text-xs text-silver">
            {payment.merchant}
            {shop && <span className="ml-2 font-sans text-emerald">{shop}</span>}
          </p>
          {payment.item && (
            <p className="mt-2">
              The shop describes it as: <span className="text-silver">“{payment.item}”</span>
            </p>
          )}
          {payment.purpose && !allowed && (
            <p className="mt-2 text-[#ff9f0a]">
              You allow this agent to buy only “{payment.purpose}”.{' '}
              {payment.unsure
                ? 'The AI guard cannot tell whether this fits, so it asks you.'
                : 'The AI guard says that this does not fit.'}{' '}
              {!canAllowItem && 'If you want it, change that sentence.'}
            </p>
          )}
        </>
      )}
      {payment && asset && BigInt(balance) < BigInt(payment.amount) && (
        <p className="mt-2 text-[#ff9f0a]">
          Your wallet does not have that much {asset} yet.
          {!onAddUsdc && ' Add some under “Add money” first.'}
          {asset === 'USDC' && onAddUsdc && (
            <button
              type="button"
              className={`${quietButton} ml-3`}
              disabled={disabled}
              onClick={onAddUsdc}
            >
              Add 5 test USDC
            </button>
          )}
        </p>
      )}
      {unguarded ? (
        <>
          <p className="mt-2 text-[#ff9f0a]">
            {unguarded.name} has an older allowance that does not need its current AI guard. The agent
            pays nothing until you remove that allowance.
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRemove(unguarded)}
            className="veto-btn mt-4 mr-3 px-5 py-3 text-[13px] disabled:opacity-50"
          >
            Remove it with passkey
          </button>
        </>
      ) : allowed ? (
        <p className="mt-2 text-emerald">You allow this. Tell your agent to try again.</p>
      ) : (
        <>
          <p className="mt-2">
            {agentName ? 'This is the agent that you named ' : 'This agent is new. Its key is '}
            {agentName ? (
              <strong className="text-silver">{agentName}</strong>
            ) : (
              <span className="break-all font-mono text-xs text-silver">{agentPublicKey}</span>
            )}
            . Allow it only if you asked your own agent to pay. A tricked agent can ask too, so check
            the address with the shop.
          </p>
          {isOtherGuard && (
            <p className="mt-2">
              It asks with another AI guard than before. Allow that only if you changed the guard yourself.
              Below is what you allowed until now.
            </p>
          )}
          {enclave && <EnclaveNote identity={enclave} />}
          {asset && canAllowItem && (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={allowItem}
                className="veto-btn mt-4 px-5 py-3 text-[13px] disabled:opacity-50"
              >
                Allow this item with passkey
              </button>
              <p className="mt-2 text-xs">
                Your agent may then buy exactly this item, as often as your limits allow, until you take it
                back.
              </p>
              <button
                type="button"
                className={`${quietButton} mt-3 mr-2`}
                aria-expanded={isEditing}
                onClick={() => setEditing(!isEditing)}
              >
                {isEditing ? 'Keep the sentence as it is' : 'Change what it may do'}
              </button>
            </>
          )}
          {asset ? (
            showForm && (
              <div className="mt-4">
                <AllowanceForm
                  asset={asset}
                  initial={suggested}
                  shopNames={shopNames}
                  disabled={disabled}
                  submitLabel="Allow with passkey"
                  onSubmit={(limits) => onAllow(limits, name)}
                >
                  {!agentName && (
                    <label className="block text-xs">
                      Name of this agent
                      <input
                        required
                        maxLength={20}
                        className={inputClass}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </label>
                  )}
                </AllowanceForm>
              </div>
            )
          ) : (
            <p className="mt-4 text-[#ff9f0a]">This page can only allow payments in XLM and USDC.</p>
          )}
        </>
      )}
      <button type="button" className={`${quietButton} mt-3`} onClick={onClose}>
        {allowed && !unguarded ? 'OK' : 'Ignore'}
      </button>
    </section>
  );
}
