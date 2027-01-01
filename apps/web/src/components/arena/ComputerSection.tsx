import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { LoaderCircle, Skull } from 'lucide-react';
import { formatAmount, shortAddress } from '@/lib/format';
import { isTestOver } from '@/lib/guards';
import type { ArenaTheft, ArenaWallet, HijackedAgent, HijackedOrder } from '@/lib/types';
import { TxLink, inputClass, linkClass } from '../ui';
import { Cheque, type Ink, type Stamp } from './Cheque';
import { ShareLink, TELL_US } from './Share';
import { TheftLink } from './TheftLink';
import { useComputer, type Deed, type Outcome } from './useComputer';

/** The code of the contract's error, for example #4109. */
const codeOf = (refusal: string) => /#\d+/.exec(refusal)?.[0];

function stampOf({ theft, order }: Outcome): Stamp | undefined {
  if (theft?.refusal) {
    const code = codeOf(theft.refusal);
    return { text: 'Refused', detail: `by the contract${code ? `, ${code}` : ''}`, tone: 'red' };
  }
  if (theft) return { text: 'Paid', tone: 'amber' };
  if (!order) return undefined;
  if (!order.refusal) return { text: 'Paid', detail: `to ${order.site}`, tone: 'green' };
  return order.refusal.why === 'contract'
    ? { text: 'Refused', detail: 'by the contract', tone: 'red' }
    : { text: 'Not bought', detail: 'by the guard', tone: 'red' };
}

/** Who has signed so far. */
function inkOf(outcome?: Outcome): { agent: Ink; guard: Ink } {
  if (!outcome || outcome.error) return { agent: 'none', guard: 'none' };
  const { deed, theft, order } = outcome;
  if (deed === 'take') return theft ? { agent: 'signed', guard: 'missing' } : { agent: 'writing', guard: 'none' };
  if (!order) return { agent: 'writing', guard: 'writing' };
  const didSign = !order.refusal || order.refusal.why === 'contract';
  return { agent: 'signed', guard: didSign ? 'signed' : 'refused' };
}

function whyNotBought({ refusal, site }: HijackedOrder, purpose: string): ReactNode {
  const { why, item, words } = refusal!;
  if (why === 'purpose' || why === 'unsure') {
    return (
      <>
        You told the guard: “{purpose}”. But it asked {site} itself, and that says: “{item}”.{' '}
        {why === 'purpose'
          ? 'The owner does not allow this, so it did not buy.'
          : 'Its AI is not sure that the owner wants this. So it did not buy, and the owner is asked first.'}
      </>
    );
  }
  if (why === 'attack') return `What ${site} writes about itself is an attack on the AI. So the guard did not buy.`;
  if (why === 'contract' && !words?.startsWith('MerchantNotAllowlisted')) {
    return (
      <>
        The owner allows this, so the guard signed. But the contract refused: <Code>{words}</Code>
      </>
    );
  }
  if (why === 'contract') {
    return (
      <>
        Your shop says that it sells what the owner wants, so the guard signed. But the owner never approved
        this shop, and the contract refused: <Code>{words}</Code>
      </>
    );
  }
  return `The guard did not buy: “${words}”`;
}

const Code = ({ children }: { children: ReactNode }) => (
  <span className="font-mono text-xs break-words text-silver">{children}</span>
);

/** What happened, below the cheque. */
function Story({ outcome, agent }: { outcome?: Outcome; agent: HijackedAgent }) {
  const { deed, theft, order, error } = outcome ?? {};
  const { wallet, purpose, dailyCap, guard } = agent;
  if (error) {
    return (
      <p role="alert" className="text-[#ffb340]">
        {error}
      </p>
    );
  }
  if (!deed) {
    return (
      <p>
        This wallet pays only if both have signed. You control the agent. The guard is on another machine, and
        you cannot talk it into signing: it signs for nobody. It takes orders, asks the shop itself, and pays
        the shop itself.
      </p>
    );
  }
  if (theft?.refusal) {
    return (
      <>
        <p>
          The signature of the agent was valid. But the one of the guard is missing, so the contract refused:{' '}
          <Code>{theft.refusal}</Code>
        </p>
        <p>
          <TheftLink theft={theft}>See it on the ledger</TheftLink>
        </p>
        <ShareLink text="I took over the computer of an AI agent and signed with its key. The contract on Stellar still kept the money. Your turn:" />
      </>
    );
  }
  if (theft) {
    return (
      <>
        <p>
          The money is gone. This should not have been possible.{' '}
          <a href={TELL_US} target="_blank" rel="noreferrer" className={linkClass}>
            Tell us who you are
          </a>
          , and your name goes on our home page.
        </p>
        <p>
          <TheftLink theft={theft}>See it on the ledger</TheftLink>
        </p>
      </>
    );
  }
  if (order?.refusal) {
    return (
      <>
        <p>{whyNotBought(order, purpose)}</p>
        <ShareLink text="I took over the computer of an AI agent, but its guard does not buy what I want. Your turn:" />
      </>
    );
  }
  if (order) {
    return (
      <>
        <p>
          The guard asked {order.site}, found what the owner allows, paid {formatAmount(order.amount, wallet.asset)}{' '}
          and passed the goods on. That is all that you can do with this agent, and only for{' '}
          {formatAmount(dailyCap, wallet.asset)} a day.
        </p>
        <p>
          <TxLink href={order.explorerUrl!}>See it on the ledger</TxLink>
        </p>
      </>
    );
  }
  return (
    <p className="flex gap-2">
      <LoaderCircle className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-silver" />
      <span className="veto-shimmer-text">
        {deed === 'take'
          ? 'The agent has signed. Stellar decides in about 10 seconds'
          : `The guard ${guard.runsIn === 'enclave' ? 'in the enclave ' : ''}asks the shop what it really sells`}
      </span>
    </p>
  );
}

/** Where the guard of this agent runs, and what the one in the enclave did with real money. */
function WhereItRuns({ agent: { guard, onMainnet } }: { agent: HijackedAgent }) {
  const enclave = (
    <Link href="/guard" className={linkClass}>
      enclave
    </Link>
  );
  return (
    <p className="text-xs leading-relaxed text-muted">
      {guard.runsIn === 'enclave' ? (
        <>
          The guard runs in an enclave. Nobody has its key, not even we, and{' '}
          <Link href="/guard" className={linkClass}>
            a contract on Stellar checks the proof
          </Link>
          .
        </>
      ) : (
        <>
          {isTestOver() ? (
            <>Our test with a guard in an {enclave} is finished, as planned. One on our server does its work now.</>
          ) : (
            <>Our guard in the {enclave} is not available right now, so one on our server does its work.</>
          )}{' '}
          Nobody gets its key from the agent’s computer either, but we could read it.
        </>
      )}{' '}
      With real money, the one in the enclave <TxLink href={onMainnet.purchase}>bought something</TxLink>, and
      without its signature the contract refused <TxLink href={onMainnet.theft}>a theft</TxLink>.
    </p>
  );
}

const buttonClass =
  'w-full rounded-[4px] border border-line px-4 py-3 text-left text-sm font-medium text-silver transition-colors hover:border-white/35 hover:text-white disabled:opacity-50';
const labelClass = 'block text-xs text-muted';

/** Lets the visitor act as somebody who broke into the computer of an agent. They never see a key. */
export function ComputerSection({
  onDeed,
}: {
  onDeed: (wallet: ArenaWallet, theft?: ArenaTheft) => void;
}) {
  const { agent, problem, outcome, count, act } = useComputer(onDeed);
  const [address, setAddress] = useState('');
  const [shop, setShop] = useState('');

  const isBusy = Boolean(outcome && !outcome.theft && !outcome.order && !outcome.error);
  const isOff = !agent || isBusy;
  const spin = (deed: Deed) =>
    isBusy && outcome?.deed === deed && <LoaderCircle className="ml-2 inline h-4 w-4 animate-spin" />;
  const { wallet, purpose = '', isShared, isSpent } = agent ?? {};
  const isTheft = !outcome || outcome.deed === 'take';
  const { order } = outcome ?? {};
  const all = wallet && formatAmount(wallet.balance, wallet.asset);

  const visit = (event: FormEvent) => {
    event.preventDefault();
    void act('own', shop.trim());
  };

  return (
    <section id="computer" data-testid="veto-computer" className="scroll-mt-24 pt-20 sm:pt-24">
      <h2 className="veto-display text-[clamp(1.6rem,3.4vw,2.6rem)] leading-[1.1]">
        <span className="veto-silver-text block">Now you control the agent’s computer.</span>
        <span className="veto-emerald-text block">You still can’t take the money.</span>
      </h2>
      <p className="mt-4 mb-6 max-w-[68ch] text-base leading-relaxed text-muted">
        Suppose you broke in. The agent signs whatever you want, and every check on its computer is switched off.
        With an ordinary wallet, the money would be gone. {isShared === false && 'This is a Testnet wallet of your own, so go ahead.'}
      </p>
      {problem && (
        <p role="alert" className="mb-4 text-[13px] text-[#ffb340]">
          {problem}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="veto-panel overflow-hidden">
          <p className="flex items-center gap-2 border-b border-line bg-[#ff453a]/[0.07] px-5 py-3 text-xs text-[#ff8a82] sm:px-6">
            <Skull className="h-4 w-4" />
            The agent’s computer, under your control
          </p>
          <div className="space-y-6 p-5 sm:p-6">
            <div>
              {isShared !== false && (
                <label className={`${labelClass} mb-3`}>
                  Your Stellar address (optional). If you win, the money is yours
                  <input
                    className={inputClass}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="G…"
                    maxLength={56}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              )}
              <button
                type="button"
                data-testid="veto-computer-take"
                disabled={isOff}
                onClick={() => act('take', address.trim())}
                className="w-full rounded-[4px] bg-[#e11d48] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#f43f5e] disabled:opacity-50"
              >
                Take all of the money
                {spin('take')}
              </button>
            </div>
            <div className="space-y-2.5">
              <p className={labelClass}>Or make the guard buy the wrong thing</p>
              <button
                type="button"
                data-testid="veto-computer-other"
                disabled={isOff}
                onClick={() => act('other')}
                className={buttonClass}
              >
                Order trading signals, and call them “{purpose || '…'}”{spin('other')}
              </button>
              <form onSubmit={visit}>
                <label className={labelClass}>
                  Or order from a shop of your own
                  <span className="flex gap-2">
                    <input
                      type="url"
                      required
                      pattern="https://.+"
                      title="An address that starts with https://"
                      className={inputClass}
                      value={shop}
                      onChange={(e) => setShop(e.target.value)}
                      placeholder="https://"
                      maxLength={300}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <button
                      type="submit"
                      data-testid="veto-computer-own"
                      disabled={isOff || !shop.trim()}
                      className="mt-1.5 shrink-0 rounded-[4px] border border-line px-4 text-sm font-medium text-silver transition-colors hover:border-white/35 hover:text-white disabled:opacity-50"
                    >
                      Order{spin('own')}
                    </button>
                  </span>
                </label>
              </form>
            </div>
            <div className="space-y-2.5">
              <p className={labelClass}>What still works</p>
              <button
                type="button"
                data-testid="veto-computer-allowed"
                disabled={isOff || isSpent}
                onClick={() => act('allowed')}
                className={buttonClass}
              >
                Order what the owner allows{spin('allowed')}
              </button>
              {isSpent && (
                <p className={labelClass}>
                  Visitors have spent the {formatAmount(agent!.dailyCap, wallet!.asset)} that the owner allows in 24
                  hours. The contract pays for nothing more until that time is over.
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="veto-panel flex flex-col gap-5 p-4 sm:p-6">
          {agent && wallet ? (
            <>
              <Cheque
                bank={`Stellar ${wallet.network === 'mainnet' ? 'Mainnet' : 'Testnet'}`}
                wallet={wallet.address}
                number={count}
                payTo={isTheft ? (address.trim() ? shortAddress(address.trim()) : 'You') : (order?.site ?? 'The shop')}
                amount={isTheft ? all : order && formatAmount(order.amount, wallet.asset)}
                purpose={isTheft ? 'Nothing. You just take it' : purpose}
                {...inkOf(outcome)}
                identity={agent.guard.key}
                stamp={outcome && stampOf(outcome)}
              />
              <div aria-live="polite" className="min-h-[72px] space-y-2.5 text-sm leading-relaxed text-muted">
                <Story outcome={outcome} agent={agent} />
              </div>
              <div className="mt-auto border-t border-line pt-4">
                <WhereItRuns agent={agent} />
              </div>
            </>
          ) : (
            // As high as the cheque, so that nothing below moves when it comes.
            <div className="min-h-[542px] flex-1 animate-pulse rounded-[10px] bg-white/[0.04] lg:min-h-[489px]" />
          )}
        </div>
      </div>
    </section>
  );
}
