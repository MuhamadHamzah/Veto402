import { Fingerprint } from 'lucide-react';
import type { NetworkName } from '@veto402/sdk/smart-account';
import { formatXlm, shortAddress } from '@/lib/format';
import { quietButton } from '../ui';
import { Deposit } from './Deposit';
import { RealMoney } from './RealMoney';
import { WalletStar } from './WalletStar';
import { newWalletSteps, type Activity } from './useWallet';

const STEPS = [
  {
    title: 'Your passkey is the only key',
    text: 'The wallet is OpenZeppelin’s smart account, unchanged. There is no seed phrase, and we never get a key to it.',
  },
  {
    title: 'You set the allowance',
    text: 'Which shops, how much per payment and how much per day. The contract checks it, not the agent.',
  },
  {
    title: 'Your agent pays',
    text: 'Claude, Cursor, any other MCP client, or our demo on Testnet. If someone tricks it, the wallet refuses.',
  },
];

/** A fingerprint that fills up when the passkey has been used, and then turns into a star. */
function Emblem({ activity, address }: { activity?: Activity; address?: string }) {
  if (activity?.star && address) {
    return (
      <div aria-hidden="true" className="veto-sky relative mx-auto h-20 w-20">
        <WalletStar address={address} className="veto-star-rise h-full w-full" />
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="relative mx-auto h-20 w-20">
      <Fingerprint strokeWidth={1.2} className="h-full w-full text-white/20" />
      <Fingerprint
        strokeWidth={1.2}
        className="absolute inset-0 h-full w-full text-emerald transition-[clip-path] duration-1000"
        style={{ clipPath: `inset(${activity?.done === 0 ? 100 : 0}% 0 0)` }}
      />
      {activity && <span className="veto-print-scan" />}
    </div>
  );
}

function Progress({
  activity: { text, hint, done },
  steps,
}: {
  activity: Activity;
  steps: number;
}) {
  return (
    <div role="status" className="mt-7 text-center">
      <div key={text} className="veto-hero-enter min-h-[106px]">
        <p className="veto-display veto-shimmer-text text-[22px] leading-tight">{text}</p>
        <p className="mt-2 text-balance">{hint}</p>
      </div>
      {done !== undefined && (
        <div aria-hidden="true" className="mx-auto mt-4 flex max-w-[200px] gap-1.5">
          {Array.from({ length: steps }, (_, step) => (
            <span
              key={step}
              className={`h-[3px] flex-1 rounded-full ${step > done ? 'bg-line' : 'bg-emerald'} ${
                step === done ? 'veto-pulse-soft' : ''
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Money that a wallet on Mainnet waits for. It is made by itself as soon as there is enough. */
function FirstDeposit({ wallet, to, arrived }: { wallet: string; to: string; arrived?: string }) {
  return (
    <>
      <WalletStar address={wallet} className="mx-auto h-16 w-16" />
      <h2 className="veto-display mt-5 text-center text-[22px] leading-tight text-white">
        Your key is ready. Now give its wallet some money.
      </h2>
      <p className="mt-3 mb-5">
        Send XLM to this address, from an exchange or another wallet. 10 XLM are enough to try it, and
        no memo is needed. When they arrive, your wallet is created by itself. That costs about 0.2 XLM,
        and the rest is yours.
      </p>
      <Deposit address={to} />
      <p role="status" className="mt-5 flex items-start gap-2.5 text-silver">
        <span aria-hidden="true" className="veto-pulse-soft mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald" />
        {arrived && arrived !== '0'
          ? `${formatXlm(arrived)} arrived. The network keeps the first 1 XLM, and a wallet needs at least 1 more.`
          : 'Waiting for your XLM. You can close this page and come back to it in this browser.'}
      </p>
    </>
  );
}

/** The page before a wallet is open: makes a new one, or finds the one that a passkey belongs to. */
export function WalletStart({
  network,
  ready,
  known,
  address,
  deposit,
  activity,
  askedFor,
  onCreate,
  onOpen,
}: {
  network: NetworkName;
  ready: boolean;
  /** Whether this browser has a passkey whose wallet could not be opened yet. */
  known: boolean;
  /** Address of the wallet that is being made or opened, as soon as it is known. */
  address?: string;
  /** Where to send the money that the wallet needs before it can be made, and what is there. */
  deposit?: { to: string; arrived?: string };
  activity?: Activity;
  /** Address of the wallet that an agent wants to pay from. */
  askedFor?: string;
  onCreate: () => void;
  onOpen: () => void;
}) {
  const canUsePasskeys = !ready || typeof PublicKeyCredential !== 'undefined';
  const isReal = network === 'mainnet';
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <section className="flex min-h-[380px] flex-col justify-center rounded-[6px] border border-line bg-panel p-6 text-[13px] leading-relaxed text-muted sm:p-8">
        {askedFor && (
          <p className="mb-4 rounded border border-[#ff9f0a]/50 bg-[#ff9f0a]/[0.06] p-3">
            An agent asks for permission to pay from your wallet{' '}
            <span className="font-mono text-xs text-silver">{shortAddress(askedFor)}</span>. Open the
            wallet to answer.
          </p>
        )}
        {!activity && deposit && address ? (
          <FirstDeposit wallet={address} {...deposit} />
        ) : (
          <Emblem activity={activity} address={address} />
        )}
        {activity && <Progress activity={activity} steps={newWalletSteps(network)} />}
        {!activity && !deposit && (
          <>
            {known && (
              <p className="mt-6">Your passkey is ready, but we could not open its wallet yet.</p>
            )}
            <button
              type="button"
              data-testid="wallet-create"
              disabled={!ready}
              onClick={onCreate}
              className="veto-btn mt-6 w-full px-5 py-4 text-sm disabled:opacity-60"
            >
              {known ? 'Try again' : 'Create wallet with passkey'}
            </button>
            <button
              type="button"
              data-testid="wallet-open"
              disabled={!ready}
              onClick={onOpen}
              className={`${quietButton} mt-3 w-full py-3 text-[13px]`}
            >
              I have one, open it with my passkey
            </button>
            <p className="mt-5 text-xs">
              {canUsePasskeys
                ? `On Stellar ${isReal ? 'Mainnet' : 'Testnet, with free test money'}. You confirm with your fingerprint, face or device PIN.`
                : 'This browser has no passkeys. Open this page in Chrome, Safari, Edge or Firefox on a device with a screen lock.'}
            </p>
          </>
        )}
        {isReal && !activity && <RealMoney className="mt-5" />}
      </section>
      <ol
        className={`grid gap-px overflow-hidden rounded-[6px] border border-line bg-line ${deposit ? 'self-start' : ''}`}
      >
        {STEPS.map(({ title, text }, i) => (
          <li key={title} className="flex gap-4 bg-panel p-5">
            <span className="veto-display w-5 shrink-0 text-2xl leading-none text-emerald">{i + 1}</span>
            <div>
              <div className="text-[15px] font-semibold text-white">{title}</div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
