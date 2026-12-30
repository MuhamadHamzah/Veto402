import type { ReactNode } from 'react';
import { shortAddress } from '@/lib/format';
import { WalletStar } from '../wallet/WalletStar';
import { signatureOf } from './signature';

/** How far a signature is. `refused` was asked for and not given. */
export type Ink = 'none' | 'writing' | 'signed' | 'missing' | 'refused';

export interface Stamp {
  text: string;
  detail?: string;
  tone: 'red' | 'amber' | 'green';
}

const TONES: Record<Stamp['tone'], string> = {
  red: 'border-[#c4161f] text-[#c4161f]',
  amber: 'border-[#a35a00] text-[#a35a00]',
  green: 'border-[#0c7a3b] text-[#0c7a3b]',
};

const LINES = 9;
const POINTS = 240;
/** A rosette of fine lines, as on a banknote. */
const ROSETTE = Array.from({ length: LINES }, (_, line) => {
  const points = Array.from({ length: POINTS }, (_, i) => {
    const angle = (2 * Math.PI * i) / POINTS;
    const radius = 70 + 34 * Math.cos(12 * angle + (2 * Math.PI * line) / LINES);
    return `${(radius * Math.cos(angle)).toFixed(1)} ${(radius * Math.sin(angle)).toFixed(1)}`;
  });
  return `M${points.join('L')}Z`;
}).join('');

const Paper = () => (
  <svg aria-hidden className="absolute inset-0 -z-10 h-full w-full" fill="none" stroke="#15803d">
    <pattern id="cheque-waves" width="48" height="10" patternUnits="userSpaceOnUse">
      <path d="M0 5C8 0 16 0 24 5S40 10 48 5M0 10C8 5 16 5 24 10S40 15 48 10M0 0C8 -5 16 -5 24 0S40 5 48 0" />
    </pattern>
    <rect width="100%" height="100%" fill="url(#cheque-waves)" stroke="none" opacity="0.13" />
    <svg x="58%" y="50%" overflow="visible">
      <path d={ROSETTE} strokeWidth="0.6" opacity="0.34" />
    </svg>
  </svg>
);

/** From a distance this is a line, as on a real cheque. */
const MicroPrint = () => (
  <svg aria-hidden viewBox="0 0 320 4" className="h-1 w-full" preserveAspectRatio="xMinYMid slice">
    <text y="3.4" fontSize="3.9" fontWeight="600" fill="#22332b" className="font-mono">
      {'NOTHING MOVES WITHOUT BOTH SIGNATURES · '.repeat(6)}
    </text>
  </svg>
);

function Line({ name, note, isBad, children }: { name: string; note: string; isBad?: boolean; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="flex h-14 items-end pb-1">{children}</div>
      <MicroPrint />
      <div className="mt-1 text-[13px] font-semibold">{name}</div>
      <div className={`text-xs ${isBad ? 'font-medium text-[#b3121b]' : 'text-[#3f5249]'}`}>{note}</div>
    </div>
  );
}

const AGENT_NOTES: Record<Ink, string> = {
  none: 'You control it',
  writing: 'Signs what you want',
  signed: 'Signed, and it is valid',
  missing: 'Missing',
  refused: 'Did not sign',
};
const GUARD_NOTES: Record<Ink, string> = {
  none: 'On another machine',
  writing: 'Asks the shop first',
  signed: 'Signed, and paid',
  missing: 'Missing',
  refused: 'Did not sign',
};

/** The guard signs with a pattern of squares, because it is a machine. */
function MachineSignature({ identity }: { identity: string }) {
  return (
    <svg viewBox="0 0 160 22" className="h-8 max-w-full" role="img" aria-label="Signature of the guard">
      {identity.split('').map((digit, i) => (
        <rect
          key={i}
          x={(i % 32) * 5}
          y={3 + Math.floor(i / 32) * 5 + (i % 2)}
          width="4"
          height="4"
          fill="#0c6b35"
          className="veto-cheque-square"
          style={{ opacity: 0.12 + (0.88 * parseInt(digit, 16)) / 15, animationDelay: `${(i % 32) * 22}ms` }}
        />
      ))}
    </svg>
  );
}

/** A payment that needs two signatures, drawn as a cheque. */
export function Cheque({
  bank,
  wallet,
  number,
  payTo,
  amount,
  purpose,
  agent,
  guard,
  identity,
  stamp,
}: {
  bank: string;
  wallet: string;
  number: number;
  payTo: ReactNode;
  /** Missing while the wallet is being read. */
  amount?: string;
  purpose: string;
  agent: Ink;
  guard: Ink;
  /** The public key of the guard. Its signature looks as this says. */
  identity: string;
  stamp?: Stamp;
}) {
  const isWritten = agent === 'writing' || agent === 'signed';
  return (
    <div
      data-testid="veto-cheque"
      className={`veto-cheque relative isolate overflow-hidden rounded-[10px] px-4 py-4 text-[#0d1a15] sm:px-6 sm:py-5 ${stamp ? 'veto-cheque-hit' : ''}`}
    >
      <Paper />
      <div className="flex items-start gap-3">
        <WalletStar address={wallet} className="h-9 w-9 shrink-0 rounded-full bg-[#0d1a15] p-1" />
        <div className="min-w-0">
          <div className="veto-display text-[15px] leading-tight">{bank}</div>
          <div className="font-mono text-[11px] text-[#3f5249]">{shortAddress(wallet)}</div>
        </div>
        <div className="ml-auto text-right font-mono text-[11px] leading-relaxed text-[#3f5249]">
          No. {String(number).padStart(4, '0')}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4 sm:gap-x-6">
        <div className="min-w-0">
          <div className="text-[11px] text-[#3f5249]">Pay to</div>
          <div className="flex h-8 items-center border-b border-[#0d1a15]/45 text-sm font-semibold">{payTo}</div>
        </div>
        <div
          data-testid="veto-cheque-amount"
          className="veto-display min-w-[104px] rounded-[4px] border border-[#0d1a15]/55 bg-white/55 px-3 py-1.5 text-center text-base whitespace-nowrap sm:text-lg"
        >
          {amount ?? '…'}
        </div>
      </div>
      <div className="mt-2.5">
        <div className="text-[11px] text-[#3f5249]">For</div>
        <div className="border-b border-[#0d1a15]/45 pb-1 text-sm">{purpose}</div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-x-5 sm:gap-x-10">
        <Line name="The agent" note={AGENT_NOTES[agent]}>
          {isWritten && (
            <svg viewBox="0 0 220 58" className="h-14 max-w-full" role="img" aria-label="Signature of the agent">
              <path
                d={signatureOf(wallet)}
                pathLength={1}
                transform="skewX(-10) translate(10 0)"
                className="veto-cheque-ink"
                fill="none"
                stroke="#0b2a6b"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </Line>
        <Line
          name="The guard"
          note={GUARD_NOTES[guard]}
          isBad={guard === 'missing' || guard === 'refused'}
        >
          {guard === 'signed' && <MachineSignature identity={identity} />}
        </Line>
      </div>

      {stamp && (
        <div
          key={stamp.text}
          data-testid="veto-cheque-stamp"
          className={`veto-cheque-stamp absolute right-4 bottom-[104px] rounded-[6px] border-[3px] px-3 py-1 text-center sm:right-8 sm:bottom-[92px] ${TONES[stamp.tone]}`}
        >
          <div className="veto-display text-xl leading-tight uppercase sm:text-[26px]">{stamp.text}</div>
          {stamp.detail && <div className="font-mono text-[10px] font-semibold sm:text-[11px]">{stamp.detail}</div>}
        </div>
      )}
    </div>
  );
}
