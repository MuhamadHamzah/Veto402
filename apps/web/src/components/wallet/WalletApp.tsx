'use client';

import { useEffect, useState } from 'react';
import { Check, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import type {
  AccountRule,
  AgentAccess,
  AgentKeys,
  NetworkName,
  PaymentLimits,
  SubmittedTx,
} from '@veto402/sdk/smart-account';
import { chooseKeys } from '@/lib/demo-keys';
import { formatAmount, formatXlm, shortAddress, toUnits } from '@/lib/format';
import { chooseNetwork, readNetwork } from '@/lib/network';
import { Panel, TxLink, quietButton } from '../ui';
import { AddAgent } from './AddAgent';
import { AddMoney } from './AddMoney';
import { AgentCard, type DemoPayment } from './AgentCard';
import {
  ApprovalRequest,
  allowsItem,
  isIntact,
  readAgentRequest,
  type AgentRequest,
} from './ApprovalRequest';
import { NetworkSwitch } from './NetworkSwitch';
import { WalletCard } from './WalletCard';
import { WalletStart } from './WalletStart';
import { useDemoAgent, type DemoStep } from './useDemoAgent';
import { useEnclave } from './useEnclave';
import { useWallet, type WalletEvent } from './useWallet';

const PASSKEY_LABEL = 'Confirm with your passkey. After that it takes about 10 seconds.';
const PAY_LABEL = {
  buy: 'The agent orders weather data. This takes 10 to 30 seconds.',
  doubt: 'The agent orders sunset times. This takes 10 to 30 seconds.',
  stray: 'The agent wants something else from the same shop. This takes 10 to 30 seconds.',
  steal: 'Sending the theft to Stellar Testnet. This takes 10 to 20 seconds.',
};
const GOODS = { buy: 'weather data', doubt: 'sunset times', stray: 'trading signals', steal: 'nothing' };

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
  const [network, setNetwork] = useState<NetworkName>();

  useEffect(() => {
    const { location } = window;
    // Browsers do not allow passkeys on IP addresses, and the local server starts on one.
    if (location.hostname === '127.0.0.1') {
      location.replace(location.href.replace('127.0.0.1', 'localhost'));
    }
    setNetwork(readNetwork());
  }, []);

  // The server cannot know the network. Nothing can be pressed until the browser has told it.
  if (!network) return <Start network="testnet" />;
  const change = (next: NetworkName) => {
    chooseNetwork(next);
    setNetwork(next);
  };
  return <Wallet key={network} network={network} onNetwork={change} />;
}

function Start({ network }: { network: NetworkName }) {
  const nothing = () => undefined;
  return (
    <>
      <NetworkSwitch network={undefined} disabled onChange={nothing} />
      <WalletStart network={network} ready={false} known={false} onCreate={nothing} onOpen={nothing} />
    </>
  );
}

/** The visitor's wallet on one network. */
function Wallet({
  network,
  onNetwork,
}: {
  network: NetworkName;
  onNetwork: (network: NetworkName) => void;
}) {
  const isReal = network === 'mainnet';
  const {
    sdk, owner, known, wallet, arrived, events, notice, busy, error,
    attempt, dismiss, record, refresh, create, open, close, change, quote,
  } = useWallet(network);
  const demo = useDemoAgent(wallet?.contractId, !isReal);
  const enclave = useEnclave(network);
  const [request, setRequest] = useState<AgentRequest | null>(null);
  /** A rule that was removed because its agent has another guard now. The owner will want the same again. */
  const [replaced, setReplaced] = useState<AccountRule>();
  /** The demo agent's last payment, by wallet and rule. */
  const [payments, setPayments] = useState<Record<string, DemoPayment>>({});
  const disabled = Boolean(busy);

  useEffect(() => {
    setRequest(readAgentRequest(new URLSearchParams(window.location.search)));
  }, []);

  const closeRequest = () => {
    setRequest(null);
    chooseNetwork(network);
  };

  const networkSwitch = <NetworkSwitch network={network} disabled={disabled} onChange={onNetwork} />;

  if (!sdk || !owner || !wallet) {
    return (
      <>
        {networkSwitch}
        <WalletStart
          network={network}
          ready={Boolean(sdk)}
          known={known}
          address={owner?.contractId}
          deposit={isReal && owner && !error ? { to: owner.payer.publicKey(), arrived } : undefined}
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
  const { xlm, usdc, explorerUrl } = sdk.NETWORKS[network];
  const shopNames: Record<string, string> = isReal ? {} : { [sdk.DEMO_MERCHANT]: 'our demo shop' };
  const symbols: Record<string, string> = { [xlm]: 'XLM', [usdc]: 'USDC' };
  const balances: Record<string, string> = { [xlm]: wallet.xlm, [usdc]: wallet.usdc };
  const agents = wallet.rules.filter(({ id }) => id !== sdk.OWNER_RULE);
  const paymentId = (rule: AccountRule) => `${contractId}/${rule.id}`;

  const accessOf = (keys: AgentKeys) =>
    sdk.checkAgentAccess(wallet, keys.agentPublicKey, keys.guardPublicKey);
  const findRule = ({ guarded }: AgentAccess, asset: string) =>
    guarded.find((rule) => rule.contract === asset && rule.limits);
  const demoKeys = demo.keys && chooseKeys(wallet, sdk.checkAgentAccess, demo.keys);
  const demoRule = demoKeys && findRule(accessOf(demoKeys), xlm);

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
      sdk.submitAddRule(owner, contractId, sdk.guardRule({ ...keys, asset, limits, name, network }))
    );

  const addUsdc = isReal
    ? undefined
    : () =>
        void change('Buying test USDC. This takes about 10 seconds.', 'Added 5 test USDC.', () =>
          sdk.sendTestUsdc(owner.payer, contractId, '5')
        );

  /** Moves real XLM that somebody sent to the fee account into the wallet. */
  const addMoney = (amount: string, as: 'USDC' | 'XLM') =>
    void change<SubmittedTx & { usdc?: string }>(
      `Putting ${formatXlm(amount)} into your wallet${as === 'USDC' ? ' as USDC' : ''}. This takes about 15 seconds.`,
      (tx) => `Added ${tx.usdc ? formatAmount(tx.usdc, 'USDC') : formatXlm(amount)}.`,
      async () => {
        const { payer } = owner;
        if (as === 'XLM') return sdk.submitTransfer(payer, { payTo: contractId, asset: xlm, amount }, network);
        // The price may move a little until the exchange has the order.
        const minUsdc = ((BigInt(await quote(amount)) * 99n) / 100n).toString();
        return sdk.buyUsdc(payer, contractId, { xlm: amount, minUsdc }, network);
      }
    );

  const payWithDemo = (rule: AccountRule, step: DemoStep) =>
    attempt({ text: PAY_LABEL[step] }, async () => {
      const payment = await demo.pay(step);
      await refresh().catch(() => undefined); // The agent has paid, even if it cannot be shown.
      const amount = formatXlm(payment.amount);
      const shop = shopNames[payment.payTo] ?? shortAddress(payment.payTo);
      setPayments((all) => ({ ...all, [paymentId(rule)]: { ...payment, step } }));
      const goods = `${GOODS[step]} for ${amount}`;
      record({
        text: payment.unsure
          ? `The AI guard asks you whether ${rule.name} may buy ${goods}.`
          : payment.refusal
            ? `Your wallet refused to ${payment.purpose ? `buy ${goods}` : `pay ${amount} to ${shop}`}.`
            : `${rule.name} paid ${amount} to ${shop}.`,
        url: payment.explorerUrl,
        refused: Boolean(payment.refusal || payment.unsure),
      });
    });

  /** Allows what the AI guard was not sure about. Then the agent buys it. */
  const allowItem = async (rule: AccountRule, { step, offer }: DemoPayment) => {
    const { limits } = rule;
    if (!limits || !offer) return;
    const items = [...(limits.items ?? []), sdk.allowedItem(offer.site, offer)];
    if (await setLimits(rule, { ...limits, items })) await payWithDemo(rule, step);
  };

  const isBroken = request !== null && !isIntact(request, network, sdk);
  const payment = request?.payment;
  const requestedAsset = payment?.asset ?? (isReal ? usdc : xlm);
  const access = request && !isBroken ? accessOf(request) : undefined;
  const requestedRule = access && findRule(access, requestedAsset);
  const alreadyAllowed =
    payment &&
    requestedRule &&
    sdk.ruleAllows(requestedRule, { ...payment, payTo: payment.merchant }) &&
    allowsItem(payment, requestedRule.limits);
  const rulesOfAgent = [...agents, ...(replaced ? [replaced] : [])].filter(
    (rule) => sdk.ruleAgent(rule) === request?.agentPublicKey
  );
  /** What this agent could do with the guard that it had before. */
  const earlierRule = rulesOfAgent.find(({ contract, limits }) => contract === requestedAsset && limits);
  const agentName = rulesOfAgent.find((rule) => rule !== replaced)?.name;
  const unguarded = access?.unguarded[0];
  const isAsked =
    request?.wallet === contractId && !isBroken && Boolean(payment || !agentName || unguarded);

  return (
    <>
    {networkSwitch}
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)] lg:grid-rows-[auto_1fr]">
      <div className="space-y-4">
        <WalletCard
          wallet={wallet}
          explorerUrl={explorerUrl}
          disabled={disabled}
          onSignOut={close}
          onAddUsdc={addUsdc}
          onSend={({ payTo, amount, symbol }) =>
            change(PASSKEY_LABEL, `Sent ${amount} ${symbol} to ${shortAddress(payTo)}.`, async () =>
              sdk.submitOwnerPayment(owner, contractId, {
                payTo,
                amount: toUnits(amount).toString(),
                asset: symbol === 'XLM' ? xlm : usdc,
              })
            )
          }
        />
        {isReal && (
          <AddMoney
            address={owner.payer.publicKey()}
            arrived={arrived}
            disabled={disabled}
            quote={quote}
            onAdd={addMoney}
          />
        )}
      </div>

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
            sdk={sdk}
            asset={symbols[requestedAsset]}
            balance={balances[requestedAsset] ?? '0'}
            current={(requestedRule ?? earlierRule)?.limits}
            allowed={Boolean(alreadyAllowed)}
            isOtherGuard={!requestedRule && earlierRule !== undefined}
            unguarded={unguarded}
            enclave={sdk.isEnclaveIdentity(request.guardPublicKey) ? request.guardPublicKey : undefined}
            agentName={agentName}
            shopNames={shopNames}
            disabled={disabled}
            onAddUsdc={addUsdc}
            onRemove={(rule) => {
              setReplaced(rule);
              remove(rule);
            }}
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
          const guard = sdk.ruleGuard(rule) ?? '';
          return (
            <AgentCard
              key={rule.id}
              rule={rule}
              asset={symbols[rule.contract ?? ''] ?? 'units'}
              agent={agent}
              guarded={
                agent !== '' && sdk.checkAgentAccess(wallet, agent, guard).guarded.includes(rule)
              }
              enclave={sdk.isEnclaveIdentity(guard) ? guard : undefined}
              isOff={enclave?.isUp === false && guard === enclave.publicKey}
              isDemo={agent === demoKeys?.agentPublicKey}
              shopNames={shopNames}
              disabled={disabled}
              onChange={(limits) => setLimits(rule, limits)}
              onRemove={() => remove(rule)}
              onPay={rule === demoRule ? (step) => void payWithDemo(rule, step) : undefined}
              onAllowItem={(payment) => void allowItem(rule, payment)}
              lastPayment={payments[paymentId(rule)]}
            />
          );
        })}
        {demo.keys !== undefined && !isAsked && (
          <AddAgent
            key={demoRule ? 'own' : 'both'}
            wallet={contractId}
            network={network}
            enclave={enclave}
            demo={
              demoKeys && !demoRule
                ? {
                    merchants: [sdk.DEMO_MERCHANT],
                    sites: { [sdk.DEMO_MERCHANT]: demoKeys.site },
                    perTxCap: '10000000',
                    dailyCap: '50000000',
                    purpose: 'Weather data',
                  }
                : undefined
            }
            shopNames={shopNames}
            disabled={disabled}
            onAllowDemo={async (limits) => {
              if (await allow(demoKeys!, xlm, limits, 'Demo agent')) demo.prepare();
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
    </>
  );
}
