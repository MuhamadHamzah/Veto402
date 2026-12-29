'use client';

import { encode } from 'uqr';
import { CopyButton } from '../ui';

function QrCode({ text }: { text: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  const dots = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])));
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code of the address"
      className="h-36 w-36 shrink-0 rounded-[4px] bg-white"
    >
      <path d={dots.join('')} fill="#000" />
    </svg>
  );
}

/** Where to send XLM. Exchanges can only send to ordinary accounts, not to a wallet contract. */
export function Deposit({ address }: { address: string }) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <QrCode text={address} />
      <div className="min-w-[180px] flex-1">
        <p data-testid="wallet-deposit" className="mb-3 break-all font-mono text-xs text-silver">
          {address}
        </p>
        <CopyButton text={address}>Copy this address</CopyButton>
      </div>
    </div>
  );
}
