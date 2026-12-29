import type { ComponentProps, ReactNode } from 'react';
import Link from 'next/link';
import { TriangleAlert } from 'lucide-react';
import { NETWORKS, contractUrl, shorten, txUrl, type ContractName, type NetworkName } from '@/lib/ledger';

/** Links inside the site keep it running. Others are ordinary links. */
export function Anchor({ href = '', children, ...rest }: ComponentProps<'a'>) {
  if (href.startsWith('/')) {
    return (
      <Link href={href} {...rest}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  );
}

export const Table = (props: ComponentProps<'table'>) => (
  <div className="doc-table" tabIndex={0} role="region" aria-label="Table">
    <table {...props} />
  </div>
);

/** Code within a sentence. A short name stays in one piece. */
export function InlineCode({ children, className, ...rest }: ComponentProps<'code'>) {
  const short = typeof children === 'string' && children.length <= 28;
  return (
    <code {...rest} className={short ? 'whitespace-nowrap' : className}>
      {children}
    </code>
  );
}

/** Something that the reader must not miss. */
export function Note({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <aside className="note flex gap-4 rounded-lg bg-panel px-5 py-4">
      <TriangleAlert className="mt-1 h-[18px] w-[18px] shrink-0 text-[#ffb340]" />
      <div className="min-w-0 space-y-2">
        {title && <p className="font-semibold text-white">{title}</p>}
        {children}
      </div>
    </aside>
  );
}

/** Steps in order, with a line that leads from one to the next. */
export const Steps = ({ children }: { children: ReactNode }) => <ol className="steps">{children}</ol>;

export function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li>
      <h3 className="step-title">{title}</h3>
      <div className="step-body">{children}</div>
    </li>
  );
}

/** A transaction, named by what it did. */
export const Tx = ({ hash, network, children }: { hash: string; network?: NetworkName; children: ReactNode }) => (
  <a href={txUrl(hash, network)}>{children}</a>
);

/** The address of one of our contracts. */
export function Contract({ name, network = 'testnet' }: { name: ContractName; network?: NetworkName }) {
  const id = NETWORKS[network].contracts[name]!;
  return (
    <a href={contractUrl(id, network)} title={id}>
      <InlineCode>{shorten(id)}</InlineCode>
    </a>
  );
}
