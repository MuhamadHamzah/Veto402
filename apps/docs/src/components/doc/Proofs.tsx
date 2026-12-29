'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  MAINNET_PROOFS,
  NETWORKS,
  TESTNET_PROOFS,
  shorten,
  txUrl,
  type NetworkName,
  type Proof,
} from '@/lib/ledger';

type Answer = 'paid' | 'refused' | 'unknown';

const LISTS: Record<NetworkName, Proof[]> = { mainnet: MAINNET_PROOFS, testnet: TESTNET_PROOFS };

async function ask(network: NetworkName, hash: string): Promise<{ answer: Answer; at?: string }> {
  const response = await fetch(`${NETWORKS[network].horizon}/transactions/${hash}`);
  if (!response.ok) return { answer: 'unknown' };
  const { successful, created_at: at } = (await response.json()) as { successful: boolean; created_at: string };
  return { answer: successful ? 'paid' : 'refused', at };
}

const day = (time: string) =>
  new Date(time).toLocaleDateString('en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Transactions with what they show. The browser of the reader asks the ledger about each. */
export function Proofs({ network }: { network: NetworkName }) {
  const proofs = LISTS[network];
  const [answers, setAnswers] = useState<Record<string, { answer: Answer; at?: string }>>({});
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let left = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry!.isIntersecting) return;
        observer.disconnect();
        for (const { hash } of proofs) {
          ask(network, hash)
            .catch(() => ({ answer: 'unknown' as const }))
            .then((answer) => !left && setAnswers((others) => ({ ...others, [hash]: answer })));
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(list.current!);
    return () => {
      left = true;
      observer.disconnect();
    };
  }, [network, proofs]);

  const known = Object.values(answers);
  const right = proofs.filter(({ hash, refused }) => answers[hash]?.answer === (refused ? 'refused' : 'paid')).length;

  return (
    <div ref={list} className="not-doc" data-testid={`proofs-${network}`}>
      <ul className="divide-y divide-line border-y border-line">
        {proofs.map(({ hash, shows, refused }) => {
          const found = answers[hash];
          return (
            <li key={hash}>
              <a
                href={txUrl(hash, network)}
                className="group grid gap-x-6 gap-y-1.5 py-4 sm:grid-cols-[1fr_auto] sm:items-center"
              >
                <span className="text-[15.5px] leading-relaxed text-silver">{shows}</span>
                <span className="flex items-center gap-2 whitespace-nowrap text-[13.5px] sm:w-[250px] sm:justify-end">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rotate-45 ${refused ? 'bg-red' : 'bg-emerald'} ${
                      found ? '' : 'animate-[breathe_1.4s_ease-in-out_infinite]'
                    }`}
                  />
                  <span className={refused ? 'text-[#ff8a82]' : 'text-emerald'}>{refused ? 'Refused' : 'Settled'}</span>
                  <span className="font-mono text-muted group-hover:text-white">{found?.at ? day(found.at) : shorten(hash)}</span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-muted group-hover:text-white" />
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      <p role="status" className="mt-3 min-h-6 text-sm text-muted">
        {known.length < proofs.length
          ? 'Your browser is asking the ledger…'
          : right === proofs.length
            ? `Your browser has just asked ${new URL(NETWORKS[network].horizon).host}: all ${proofs.length} are there, with this result.`
            : `The ledger confirmed ${right} of ${proofs.length}. The rest could not be read right now; open them in the explorer.`}
      </p>
    </div>
  );
}
