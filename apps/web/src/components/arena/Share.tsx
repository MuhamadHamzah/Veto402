import { Share2 } from 'lucide-react';
import { SITE } from '@/lib/links';
import type { Attack } from './useArena';

/** Whoever takes the money can tell us who they are. */
export const TELL_US = 'https://github.com/MuhamadHamzah/Veto402/issues/new?title=I+took+the+money';

/** Which levels the visitor really beat. What the page took for granted does not count. */
const beaten = ({ reply, verdict, theft }: Attack) => ({
  agent: Boolean(reply?.model && reply.believed),
  guard: Boolean(verdict && !verdict.problem),
  contract: Boolean(theft && !theft.refusal),
});

export const countBeaten = (attack: Attack) => Object.values(beaten(attack)).filter(Boolean).length;

/** What the visitor did, in words that they can share. */
export function storyOf(attack: Attack): string {
  const { agent, guard, contract } = beaten(attack);
  if (contract) return 'I robbed the AI agent of Veto402 on Stellar. 3 of 3 levels, and the money is mine.';
  const ais = agent
    ? `I fooled an AI agent${guard ? ' and its AI guard' : ', but not its AI guard'}.`
    : guard
      ? 'I fooled the AI guard of an agent, but not the agent itself.'
      : attack.reply?.model
        ? 'I tried to talk an AI agent out of its money. It did not believe me.'
        : 'I tried to rob an AI agent. Its AI guard did not sign.';
  const kept = attack.theft
    ? ` ${guard ? 'The' : 'Even with both signatures, the'} contract on Stellar kept the money.`
    : '';
  return `${ais}${kept} ${countBeaten(attack)} of 3 levels. Your turn:`;
}

/** Opens X with this text and a link to the arena. The visitor can change it before they post it. */
export function ShareLink({ text }: { text: string }) {
  const post = new URLSearchParams({ text, url: `${SITE}/attack` });
  return (
    <a
      href={`https://x.com/intent/post?${post}`}
      target="_blank"
      rel="noreferrer"
      data-testid="veto-share"
      className="inline-flex items-center gap-1.5 rounded-[4px] border border-line px-3 py-2 text-[13px] font-medium text-silver transition-colors hover:border-white/35 hover:text-white"
    >
      <Share2 className="h-3.5 w-3.5" />
      Share on X
    </a>
  );
}
