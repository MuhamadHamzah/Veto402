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

export function readAgentRequest(params: URLSearchParams): AgentRequest | null {
  const [wallet, agentPublicKey, guardPublicKey] = ['wallet', 'agent', 'guard'].map((name) =>
    params.get(name)
  );
  if (!wallet || !agentPublicKey || !guardPublicKey) return null;
  return { wallet, agentPublicKey, guardPublicKey, payment: readPaymentRequest(params) };
}

/** Whether every key and address in the link is complete. The agent may have miscopied one. */
export function isIntact(
  { wallet, payment, ...keys }: AgentRequest,
  network: NetworkName,
  { guardRule }: Sdk
): boolean {
  const merchants = [wallet, ...(payment ? [payment.merchant] : [])];
  try {
    // Reads them all
    guardRule({ ...keys, network, limits: { merchants, perTxCap: '0', dailyCap: '0' } });
    return true;
  } catch {
    return false;
  }
}

type Allowance = NonNullable<AccountRule['limits']>;
const ONE_UNIT = '10000000';

/** What to suggest: the limits as they are, plus what the agent asks for. */
function suggest(payment: PaymentRequest | null, current?: Allowance): PaymentLimits {
  const shops = current?.merchants ?? [];
  const merchants =
    shops === 'any' ? shops : [...new Set([...shops, ...(payment ? [payment.merchant] : [])])];
  const purpose = current?.purpose;
  return { merchants, ...raiseLimits(current, payment?.amount ?? ONE_UNIT), ...(purpose && { purpose }) };
}

export function ApprovalRequest({
  request: { agentPublicKey, payment },
  asset,
  balance,
  current,
  allowed,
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
  /** Symbol of the asset, or undefined if this page does not know it. */
  asset: string | undefined;
  /** What the wallet has of it. */
  balance: string;
  /** What the agent may already pay in this asset. */
  current: Allowance | undefined;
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
  const shop = payment && shopNames[payment.merchant];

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
              You allow this agent to buy only “{payment.purpose}”, and the AI guard says that this does
              not fit. If you want it, change that sentence.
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
          {enclave && <EnclaveNote identity={enclave} />}
          <div className="mt-4">
            {asset ? (
              <AllowanceForm
                asset={asset}
                initial={suggest(payment, current)}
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
            ) : (
              <p className="text-[#ff9f0a]">This page can only allow payments in XLM and USDC.</p>
            )}
          </div>
        </>
      )}
      <button type="button" className={`${quietButton} mt-3`} onClick={onClose}>
        {allowed && !unguarded ? 'OK' : 'Ignore'}
      </button>
    </section>
  );
}
