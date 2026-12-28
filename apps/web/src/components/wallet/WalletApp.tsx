'use client';

import { useEffect, useState } from 'react';
import { Check, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import type {
  AccountRule,
  AgentAccess,
  AgentKeys,
  PaymentLimits,
} from '@veto402/sdk/smart-account';
import { formatXlm, shortAddress, toUnits } from '@/lib/format';
import type { PaymentAttempt } from '@/lib/types';
import { Panel, TxLink, quietButton } from '../ui';
import { AddAgent } from './AddAgent';
import { AgentCard } from './AgentCard';
import { ApprovalRequest, isIntact, readAgentRequest, type AgentRequest } from './ApprovalRequest';
import { WalletCard } from './WalletCard';
import { WalletStart } from './WalletStart';
import { useDemoAgent, type DemoStep } from './useDemoAgent';
import { useWallet, type WalletEvent } from './useWallet';

const PASSKEY_LABEL = 'Confirm with your passkey. After that it takes about 10 seconds.';
const PAY_LABEL = {
  buy: 'The agent pays the shop. This takes 10 to 30 seconds.',
  stray: 'The agent wants something else from the same shop. This takes 10 to 30 seconds.',
  steal: 'Sending the theft to Stellar Testnet. This takes 10 to 20 seconds.',
};

/** What is going on right now: progress, a problem, or, for a few seconds, what has just happened. */
function Status({
  busy,
  error,
  notice,
  onDismiss,
}: {
  busy?: string;
  error: string;
  notice?: WalletEvent;
  onDismiss: () => void;
}) {
  if (!busy && !error && !notice) return null;
  const leavesByItself = !busy && !error;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
      <div
        role={error ? 'alert' : 'status'}
        onAnimationEnd={leavesByItself ? onDismiss : undefined}
        className={`pointer-events-auto flex max-w-[620px] items-start gap-3 rounded-[6px] border bg-[#111513] px-4 py-3 text-[13px] leading-relaxed text-silver shadow-[0_12px_40px_rgba(0,0,0,0.6)] ${
          error ? 'border-[#ff453a]/50' : 'border-[var(--line-strong)]'
        } ${leavesByItself ? 'veto-passing-note' : ''}`}
      >
        {busy ? (
          <>
            <LoaderCircle className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-emerald" />
            {busy}
          </>
        ) : (
          <>
            <span className="min-w-0 break-words">
              {error || notice?.text}{' '}
              {!error && notice?.url && <TxLink href={notice.url}>See it on the ledger</TxLink>}
            </span>
            <button type="button" aria-label="Dismiss" onClick={onDismiss} className="mt-0.5 text-muted hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Lets a visitor make a wallet with their passkey, give agents an allowance and take it back. */
export function WalletApp() {
  const {
    sdk, owner, known, wallet, events, notice, busy, error,
    attempt, dismiss, record, refresh, create, open, close, change,
  } = useWallet();
  const demo = useDemoAgent(wallet?.contractId);
  const [request, setRequest] = useState<AgentRequest | null>(null);
  /** The demo agent's last payment, by wallet and rule. */
  const [payments, setPayments] = useState<Record<string, PaymentAttempt>>({});
  const disabled = Boolean(busy);

  useEffect(() => {
    const { location } = window;
    // Browsers do not allow passkeys on IP addresses, and the local server starts on one.
    if (location.hostname === '127.0.0.1') {
      location.replace(location.href.replace('127.0.0.1', 'localhost'));
    }
    setRequest(readAgentRequest(new URLSearchParams(location.search)));
  }, []);

  const closeRequest = () => {
    setRequest(null);
    window.history.replaceState(null, '', window.location.pathname);
  };

  if (!sdk || !owner || !wallet) {
    return (
      <>
        <WalletStart
          ready={Boolean(sdk)}
          known={known}
          address={owner?.contractId}
          activity={busy}
          askedFor={request?.wallet}
          onCreate={() => void create()}
          onOpen={() => void open()}
        />
        <Status error={error} notice={notice} onDismiss={dismiss} />
      </>
    );
  }

  const { contractId } = wallet;
  const shopNames = { [sdk.DEMO_MERCHANT]: 'our demo shop' };
  const symbols: Record<string, string> = { [sdk.XLM_SAC]: 'XLM', [sdk.USDC_SAC]: 'USDC' };
  const balances: Record<string, string> = { [sdk.XLM_SAC]: wallet.xlm, [sdk.USDC_SAC]: wallet.usdc };
  const agents = wallet.rules.filter(({ id }) => id !== sdk.OWNER_RULE);
  const paymentId = (rule: AccountRule) => `${contractId}/${rule.id}`;

  const accessOf = (keys: AgentKeys) =>
    sdk.checkAgentAccess(wallet, keys.agentPublicKey, keys.guardPublicKey);
  const findRule = ({ guarded }: AgentAccess, asset: string) =>
    guarded.find((rule) => rule.contract === asset && rule.limits);
  const demoRule = demo.keys && findRule(accessOf(demo.keys), sdk.XLM_SAC);

  const remove = (rule: AccountRule) =>
    void change(PASSKEY_LABEL, `${rule.name} cannot pay any more.`, () =>
      sdk.submitRemoveRule(owner, contractId, rule.id)
    );

  const setLimits = (rule: AccountRule, limits: PaymentLimits) =>
    change(PASSKEY_LABEL, `Changed what ${rule.name} may pay.`, () =>
      sdk.submitSetLimits(owner, contractId, rule.id, limits)
    );

  const allow = (keys: AgentKeys, asset: string, limits: PaymentLimits, name: string) =>
    change(PASSKEY_LABEL, `Gave ${name} an allowance.`, () =>
      sdk.submitAddRule(owner, contractId, sdk.guardRule({ ...keys, asset, limits, name }))
    );

  const addUsdc = () =>
    void change('Buying test USDC. This takes about 10 seconds.', 'Added 5 test USDC.', () =>
      sdk.sendTestUsdc(owner.payer, contractId, '5')
    );

  const payWithDemo = (rule: AccountRule, step: DemoStep) =>
    attempt({ text: PAY_LABEL[step] }, async () => {
      const payment = await demo.pay(step);
      await refresh().catch(() => undefined); // The agent has paid, even if it cannot be shown.
      const amount = formatXlm(payment.amount);
      const shop = shopNames[payment.payTo] ?? shortAddress(payment.payTo);
      setPayments((all) => ({ ...all, [paymentId(rule)]: payment }));
      record({
        text: payment.refusal
          ? payment.purpose
            ? `Your wallet refused to buy ${step === 'stray' ? 'trading signals' : 'weather data'} for ${amount}.`
            : `Your wallet refused to pay ${amount} to ${shop}.`
          : `${rule.name} paid ${amount} to ${shop}.`,
        url: payment.explorerUrl,
        refused: Boolean(payment.refusal),
      });
    });

  const isBroken = request !== null && !isIntact(request, sdk);
  const payment = request?.payment;
  const requestedAsset = payment?.asset ?? sdk.XLM_SAC;
  const access = request && !isBroken ? accessOf(request) : undefined;
  const requestedRule = access && findRule(access, requestedAsset);
  const alreadyAllowed =
    payment &&
    requestedRule &&
    sdk.ruleAllows(requestedRule, { ...payment, payTo: payment.merchant }) &&
    // The AI guard has said no to this item. Another sentence can change that.
    (!payment.purpose || payment.purpose !== requestedRule.limits?.purpose);
  const agentName = agents.find((rule) => sdk.ruleAgent(rule) === request?.agentPublicKey)?.name;
  const unguarded = access?.unguarded[0];
  const isAsked =
    request?.wallet === contractId && !isBroken && Boolean(payment || !agentName || unguarded);

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)] lg:grid-rows-[auto_1fr]">
      <WalletCard
        wallet={wallet}
        disabled={disabled}
        onSignOut={close}
        onAddUsdc={addUsdc}
        onSend={({ payTo, amount, symbol }) =>
          change(PASSKEY_LABEL, `Sent ${amount} ${symbol} to ${shortAddress(payTo)}.`, async () =>
            sdk.submitOwnerPayment(owner, contractId, {
              payTo,
              amount: toUnits(amount).toString(),
              asset: symbol === 'XLM' ? sdk.XLM_SAC : sdk.USDC_SAC,
            })
          )
        }
      />

      {/* On phones, whoever comes with a request sees it first */}
      <div className={`space-y-4 lg:row-span-2 ${request ? 'max-lg:order-first' : ''}`}>
        {isBroken && (
          <Panel title="This link has a mistake in it">
            <p>Your agent did not copy it correctly. Ask it to send the link again.</p>
            <button type="button" className={quietButton} onClick={closeRequest}>
              OK
            </button>
          </Panel>
        )}
        {request && !isBroken && request.wallet !== contractId && (
          <Panel title="An agent asks for your permission">
            <p>
              It wants to pay from another wallet:{' '}
              <span className="break-all font-mono text-xs text-silver">{request.wallet}</span>
            </p>
            <button type="button" className={quietButton} onClick={() => void open()}>
              Open that wallet with its passkey
            </button>
          </Panel>
        )}
        {request && isAsked && (
          <ApprovalRequest
            request={request}
            asset={symbols[requestedAsset]}
            balance={balances[requestedAsset] ?? '0'}
            current={requestedRule?.limits}
            allowed={Boolean(alreadyAllowed)}
            unguarded={unguarded}
            agentName={agentName}
            shopNames={shopNames}
            disabled={disabled}
            onAddUsdc={addUsdc}
            onRemove={remove}
            onClose={closeRequest}
            onAllow={(limits, name) =>
              void (requestedRule
                ? setLimits(requestedRule, limits)
                : allow(request, requestedAsset, limits, name))
            }
          />
        )}
        {agents.map((rule) => {
          const agent = sdk.ruleAgent(rule) ?? '';
          const guard = rule.signers.find(({ address }) => address === sdk.TESTNET_VERIFIER_ID);
          return (
            <AgentCard
              key={rule.id}
              rule={rule}
              asset={symbols[rule.contract ?? ''] ?? 'units'}
              agent={agent}
              guarded={
                agent !== '' &&
                sdk.checkAgentAccess(wallet, agent, guard?.key ?? '').guarded.includes(rule)
              }
              shopNames={shopNames}
              disabled={disabled}
              onChange={(limits) => setLimits(rule, limits)}
              onRemove={() => remove(rule)}
              onPay={rule === demoRule ? (step) => void payWithDemo(rule, step) : undefined}
              lastPayment={payments[paymentId(rule)]}
            />
          );
        })}
        {demo.keys !== undefined && !isAsked && (
          <AddAgent
            key={demoRule ? 'own' : 'both'}
            wallet={contractId}
            demo={
              demo.keys && !demoRule
                ? {
                    merchants: [sdk.DEMO_MERCHANT],
                    perTxCap: '10000000',
                    dailyCap: '50000000',
                    purpose: 'Weather data',
                  }
                : undefined
            }
            shopNames={shopNames}
            disabled={disabled}
            onAllowDemo={async (limits) => {
              if (await allow(demo.keys!, sdk.XLM_SAC, limits, 'Demo agent')) demo.prepare();
            }}
          />
        )}
      </div>

      {events.length > 0 && (
        <Panel title="What happened">
          <ul className="divide-y divide-line">
            {events.map(({ text, url, refused }, i) => (
              <li key={events.length - i} className="flex items-start gap-2.5 py-2">
                {refused ? (
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald" />
                ) : (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                )}
                <span className="min-w-0 flex-1 text-silver">{text}</span>
                {url && (
                  <span className="shrink-0">
                    <TxLink href={url}>Proof</TxLink>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Status busy={busy?.text} error={error} notice={notice} onDismiss={dismiss} />
    </div>
  );
}
