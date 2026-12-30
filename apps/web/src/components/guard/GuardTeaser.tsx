'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { GUARD_FILE, type PublishedGuard } from '@/lib/guards';
import { ProofLayer } from './ProofLayer';
import { fromHex, partsOf } from './parts';

/** The proof of our guard, which lights up in the order in which the contract follows it. */
export function GuardTeaser() {
  const box = useRef<HTMLAnchorElement>(null);
  const [quote, setQuote] = useState<Uint8Array>();

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry!.isIntersecting) return;
        observer.disconnect();
        fetch(GUARD_FILE)
          .then((res) => res.json())
          .then(({ proof }: PublishedGuard) => setQuote(fromHex(proof.quote)))
          .catch(() => undefined);
      },
      { threshold: 0.3 }
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <Link
      ref={box}
      href="/guard"
      aria-label="Check the proof of our guard"
      className="veto-panel block min-h-[369px] p-5 transition-colors hover:border-[#38bdf8]/40 sm:min-h-[478px] sm:p-7"
    >
      <ol className="space-y-4">
        {quote &&
          partsOf(quote).map((part, rank) => (
            <ProofLayer key={part.title} part={part} rank={rank} quote={quote} verdict="genuine" />
          ))}
      </ol>
    </Link>
  );
}
