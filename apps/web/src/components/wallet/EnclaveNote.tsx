import { KNOWN_GUARDS } from '@/lib/guards';
import { DOCS } from '@/lib/links';

/** Which program guards an agent, if its guard runs in an enclave instead of holding somebody's key. */
export function EnclaveNote({ identity }: { identity: string }) {
  const version = KNOWN_GUARDS[identity];
  return (
    <p className="mt-2" data-testid="wallet-enclave">
      {version ? (
        <>
          Its AI guard is <span className="text-silver">Veto402 {version} in an Intel enclave</span>,
          which hides the key of the guard from everyone, us included.
        </>
      ) : (
        <span className="text-[#ff9f0a]">
          Its AI guard runs in an Intel enclave, but it is not a version of Veto402 that this page
          knows. Trust it only if you know the program{' '}
          <span className="break-all font-mono text-xs">{identity}</span>.
        </span>
      )}{' '}
      <a
        href={version ? '/guard' : `${DOCS}/trust/enclave`}
        target="_blank"
        rel="noreferrer"
        className="text-silver underline underline-offset-2 hover:text-white"
      >
        How to check that
      </a>
    </p>
  );
}
