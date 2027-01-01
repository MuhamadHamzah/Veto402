'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, LoaderCircle, X } from 'lucide-react';
import type * as Sdk from '@veto402/sdk/smart-account';
import type { EnclaveGuard } from '@veto402/sdk/smart-account';
import { reason } from '@/lib/format';
import { GUARD_FILE, REPO, isTestOver, type PublishedGuard } from '@/lib/guards';
import { TxLink, quietButton } from '../ui';
import { useEnclave } from '../wallet/useEnclave';
import { ProofLayer, type Verdict } from './ProofLayer';
import { fromHex, partsOf } from './parts';

/** The saved proof is as good as a new one, so nobody has to wait long for the machine. */
const MACHINE_TIMEOUT_MS = 5000;

interface Found {
  sdk: typeof Sdk;
  published: PublishedGuard;
  /** What the machine just answered, or else what it answered when we saved it. */
  guard: EnclaveGuard;
  isLive: boolean;
}

async function find(): Promise<Found> {
  const [sdk, published] = await Promise.all([
    import('@veto402/sdk/smart-account'),
    fetch(GUARD_FILE).then((res) => res.json() as Promise<PublishedGuard>),
  ]);
  const answer = await Promise.race([
    sdk.readEnclaveGuard(published.url).catch(() => undefined),
    new Promise<undefined>((done) => setTimeout(done, MACHINE_TIMEOUT_MS)),
  ]);
  const isLive = answer?.identity === published.identity;
  return { sdk, published, guard: isLive ? answer : published, isLive };
}

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const date = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** What runs on the machine, and the image in it. */
function readProgram({ sdk, guard }: Found) {
  try {
    const { system, compose, doubts } = sdk.inspectGuard(guard);
    const [, digest] = /image: \S+@(sha256:[0-9a-f]{64})/.exec(compose) ?? [];
    const problem = doubts.length ? `The machine has ${doubts.join(', and ')}.` : undefined;
    return { system, compose: compose.trim(), digest, problem };
  } catch (err) {
    return { problem: reason(err) };
  }
}

interface Build {
  /** Leads to the statement that GitHub signed about it. */
  url: string;
  /** Missing if GitHub keeps the statement elsewhere, as it does with old ones. */
  commit?: string;
}

/** What GitHub signed about an image that it built from this repository. */
async function findBuild(digest: string): Promise<Build> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/attestations/${digest}`);
  if (res.status === 404) throw new Error('GitHub did not build this image from our repository.');
  if (!res.ok) throw new Error(`GitHub does not answer now (${res.status}).`);
  const [{ bundle, bundle_url: file }] = (await res.json()).attestations;
  const [id] = new URL(file).pathname.split('/').at(-1)!.split('.');
  const statement = bundle && JSON.parse(atob(bundle.dsseEnvelope.payload));
  return {
    url: `https://github.com/${REPO}/attestations/${id}`,
    commit: statement?.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit,
  };
}

/** What the date on the ledger means. */
function sayUntil(until: number, isLive: boolean): string {
  if (until > Date.now() / 1000) return `The ledger accepts what it signs until ${date(until)}.`;
  if (isLive) return 'Its proof is not on the ledger now. The next agent that pays puts it there first.';
  return until ? `The ledger accepted what it signed until ${date(until)}.` : 'Its proof is not on the ledger.';
}

type StepState = 'waiting' | 'busy' | 'holds' | 'broken' | 'unknown';

const CIRCLES: Record<StepState, string> = {
  waiting: 'border-line text-transparent',
  busy: 'border-line text-silver',
  holds: 'border-emerald/50 bg-emerald/15 text-emerald',
  broken: 'border-[#ff453a]/60 bg-[#ff453a]/15 text-[#ff8a82]',
  unknown: 'border-[#ff9f0a]/60 text-[#ff9f0a]',
};

function Step({ title, state, children }: { title: string; state: StepState; children?: ReactNode }) {
  return (
    <li className="group relative flex gap-4 pb-7 last:pb-0" data-state={state}>
      <span
        aria-hidden
        className={`absolute top-7 bottom-0 left-[13px] w-px transition-colors duration-500 group-last:hidden ${
          state === 'holds' ? 'bg-emerald/50' : 'bg-line'
        }`}
      />
      <span
        aria-hidden
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-colors duration-500 ${CIRCLES[state]}`}
      >
        {state === 'busy' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
        {state === 'holds' && <Check className="h-3.5 w-3.5" />}
        {state === 'broken' && <X className="h-3.5 w-3.5" />}
        {state === 'unknown' && '?'}
      </span>
      <div className="min-w-0 flex-1">
        <h3
          className={`pt-0.5 text-[15px] font-semibold transition-colors duration-500 ${
            state === 'broken' ? 'text-[#ff8a82]' : state === 'waiting' ? 'text-muted' : 'text-white'
          }`}
        >
          {title}
        </h3>
        <div
          className={`mt-1.5 space-y-2 text-[13px] leading-relaxed text-muted transition-opacity duration-500 ${
            state === 'waiting' || state === 'broken' ? 'opacity-35' : ''
          }`}
        >
          {children}
        </div>
      </div>
    </li>
  );
}

/** Lets the visitor's browser follow the guard from Intel's root key to our source code. */
export function GuardCheck() {
  const [found, setFound] = useState<Found>();
  const [error, setError] = useState('');
  const [changed, setChanged] = useState<number>();
  /** What the contract says about the proof as it is now, or undefined while it is asked. */
  const [answer, setAnswer] = useState<{ isGenuine: boolean; refusal?: string }>();
  /** Whether the contract has accepted the original. */
  const [isProven, setIsProven] = useState(false);
  const [build, setBuild] = useState<Partial<Build> & { problem?: string }>();
  const [until, setUntil] = useState<number>();
  const enclave = useEnclave('mainnet');

  useEffect(() => {
    find().then(setFound, (err) => setError(reason(err)));
  }, []);

  const parts = useMemo(() => (found ? partsOf(fromHex(found.guard.proof.quote)) : []), [found]);
  const program = useMemo(() => found && readProgram(found), [found]);
  const quote = useMemo(() => {
    const bytes = found && fromHex(found.guard.proof.quote);
    if (bytes && changed !== undefined) bytes[changed]! ^= 1;
    return bytes;
  }, [found, changed]);

  useEffect(() => {
    if (!found || !quote) return;
    let isCurrent = true;
    setAnswer(undefined);
    const { sdk, published, guard } = found;
    sdk.checkGuardProof({ ...guard.proof, quote: toHex(quote) }, published.network).then(
      (identity) => {
        if (!isCurrent) return;
        const isGenuine = identity === published.identity;
        setAnswer({ isGenuine });
        setIsProven((before) => before || isGenuine);
      },
      (err) => isCurrent && setAnswer({ isGenuine: false, refusal: reason(err) })
    );
    return () => {
      isCurrent = false;
    };
  }, [found, quote]);

  useEffect(() => {
    if (!found) return;
    const { sdk, published, guard } = found;
    sdk
      .readProvenUntil(guard.identity, guard.proof.key, published.network)
      .then(setUntil, () => setUntil(0));
    if (program?.digest) {
      findBuild(program.digest).then(setBuild, (err) => setBuild({ problem: reason(err) }));
    }
  }, [found, program]);

  if (error) {
    return (
      <p role="alert" className="veto-panel p-5 text-[13px] text-[#ff8a82]">
        This check could not start: {error}
      </p>
    );
  }

  const network = found && found.sdk.NETWORKS[found.published.network];
  const verdict: Verdict = !answer ? 'checking' : answer.isGenuine ? 'genuine' : 'refused';
  /** Every step rests on the ones before it. */
  const after = (state: StepState): StepState => (answer?.isGenuine ? state : 'waiting');
  const part = parts.find(({ from, to }) => changed !== undefined && changed >= from && changed < to);
  const isOnLedger = until !== undefined && until > Date.now() / 1000;
  /** The key went with the machine. Some networks block the machine, so our server must not reach it either. */
  const isKeyGone = Boolean(found && !found.isLive && !enclave?.isUp && isTestOver());

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
      <ol className="veto-panel p-5 sm:p-7" data-testid="guard-check">
        <Step
          title={verdict === 'refused' ? 'The contract refuses this proof' : 'Intel’s chip signed this proof'}
          state={verdict === 'checking' ? 'busy' : verdict === 'genuine' ? 'holds' : 'broken'}
        >
          {!isProven && <p>{found ? `Asking the contract on ${network!.title}…` : 'Asking the guard…'}</p>}
          {isProven && (
            <>
              <p>
                {found!.isLive
                  ? 'The guard showed it to your browser just now.'
                  : 'Your browser took the last proof that the guard left with us.'}{' '}
                A{' '}
                <TxLink href={`${network!.explorerUrl}/contract/${network!.enclaveVerifierId}`}>
                  contract on {network!.title}
                </TxLink>{' '}
                followed its signatures from Intel’s root key to this machine.
              </p>
              <p>
                Machine, system and program together have this identity. The owner of a wallet trusts it
                instead of a key:{' '}
                <span className="font-mono text-xs break-all text-silver" data-testid="guard-identity">
                  {found!.published.identity}
                </span>
              </p>
            </>
          )}
        </Step>
        <Step
          title={`The machine ${isKeyGone ? 'ran' : 'runs'} this program and no other`}
          state={after(program?.digest && !program.problem ? 'holds' : 'broken')}
        >
          {isProven && program?.problem && <p>{program.problem}</p>}
          {isProven && program?.compose && (
            <>
              {program.system && (
                <p>
                  Its system is{' '}
                  <TxLink href="https://github.com/Dstack-TEE/dstack">{program.system}</TxLink>, exactly
                  as it was published. It starts only what this file says, and one changed letter would
                  give another identity.
                </p>
              )}
              <pre className="overflow-auto rounded border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-silver sm:max-h-40">
                {program.compose}
              </pre>
            </>
          )}
        </Step>
        <Step
          title="GitHub built it from our source code"
          state={after(!build ? 'busy' : build.url ? 'holds' : 'unknown')}
        >
          {isProven && build?.url && (
            <p>
              GitHub signed that it comes from{' '}
              <TxLink href={build.url}>
                {build.commit ? `commit ${build.commit.slice(0, 7)}` : 'this repository'}
              </TxLink>
              . A second build on another machine gave the same bytes.
            </p>
          )}
          {isProven && build?.problem && (
            <p>
              {build.problem}{' '}
              <TxLink href={`https://github.com/${REPO}/attestations`}>See what it signed</TxLink>
            </p>
          )}
        </Step>
        <Step
          title="No payment without its signature"
          state={after(isKeyGone ? 'holds' : until === undefined ? 'busy' : isOnLedger ? 'holds' : 'unknown')}
        >
          {isProven && (isKeyGone || until !== undefined) && (
            <p>
              The guard made its key in the enclave, so nobody has a copy.{' '}
              {isKeyGone
                ? 'It went with the machine when we switched that off, so nobody can ever sign with it again.'
                : sayUntil(until!, found!.isLive)}
            </p>
          )}
        </Step>
      </ol>

      <section className="veto-panel p-5 sm:p-7">
        <h2 className="text-[15px] font-semibold text-white">Now try to forge it</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
          This is the proof, one square for each byte. Click on any square to change a single bit, and the
          contract looks at it again.
        </p>
        {!quote && <div className="veto-pulse-soft mt-6 h-[400px] rounded bg-white/[0.03]" />}
        <ol className="mt-6 space-y-4">
          {quote &&
            parts.map((each, rank) => (
              <ProofLayer
                key={each.title}
                part={each}
                rank={rank}
                quote={quote}
                changed={changed}
                verdict={verdict}
                onPick={(at) => setChanged(at === changed ? undefined : at)}
              />
            ))}
        </ol>
        <div
          aria-live="polite"
          className="mt-6 flex min-h-[52px] items-start justify-between gap-4 text-[13px] leading-relaxed"
        >
          {part && (
            <>
              <p data-testid="forgery" className={verdict === 'refused' ? 'text-[#ff8a82]' : 'text-silver'}>
                {verdict === 'checking' && `You changed one bit of ${part.object}. Asking the contract…`}
                {verdict === 'refused' && `You changed one bit of ${part.object}. The contract refused.`}
                {verdict === 'genuine' &&
                  'The contract still accepts it, because it does not rely on this byte. It is the same guard.'}
                {answer?.refusal && (
                  <span className="mt-0.5 block font-mono text-[11px] break-all text-muted">
                    {answer.refusal}
                  </span>
                )}
              </p>
              <button
                type="button"
                className={`${quietButton} shrink-0`}
                onClick={() => setChanged(undefined)}
              >
                Put it back
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
