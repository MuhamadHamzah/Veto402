import { NETWORKS } from '@veto402/sdk/smart-account';
import published from '../../../public/enclave-guard.json';
import { DOCS } from '@/lib/links';
import { REPO, type PublishedGuard } from '@/lib/guards';
import { SiteHeader } from '../LandingMotion';
import { SiteFooter } from '../SiteFooter';
import { TxLink } from '../ui';
import { GuardCheck } from './GuardCheck';

const { network, transactions, program } = published as PublishedGuard;
/** What the machine runs, as it recorded it. */
const [, image] = /image: (\S+)/.exec(JSON.parse(program).docker_compose_file)!;

const LEDGER = [
  { step: 'enclaveProof', text: 'The contract checked the proof and noted the key of the guard' },
  { step: 'enclaveRule', text: 'A wallet let an agent buy one thing, but only through this guard' },
  { step: 'enclavePurchase', text: 'The agent ordered it, and the guard bought it from stellar.org for 0.01 USDC' },
  {
    step: 'enclaveTheft',
    text: 'With everything that is on the agent’s machine, but without the enclave, the contract refused',
  },
];

const HOLDERS = [
  { place: 'On the machine of the agent', holder: 'Whoever breaks into that machine' },
  { place: 'On a machine of its own', holder: 'Whoever runs that machine, or breaks into it' },
  { place: 'In the enclave', holder: 'Nobody, unless they take the machine apart' },
];

const heading = 'veto-display text-2xl leading-[1.12] text-white sm:text-[32px]';
const text = 'text-[15px] leading-relaxed text-muted';
const link = 'text-[#38bdf8] hover:underline';
const split = 'mt-24 grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] lg:gap-14';

export function GuardPage() {
  const { title, explorerUrl } = NETWORKS[network];
  return (
    <div className="min-h-screen overflow-x-clip bg-canvas text-silver">
      <SiteHeader />
      <main className="mx-auto max-w-[1240px] px-4 pb-28 sm:px-6">
        <div className="pt-28 pb-8 sm:pt-32">
          <h1 className="veto-display text-[clamp(2rem,4.4vw,3.6rem)] leading-[1.04]">
            <span className="veto-silver-text">Nobody has the key of our guard.</span>{' '}
            <span className="veto-emerald-text">Not even us.</span>
          </h1>
          <p className="mt-4 max-w-[66ch] text-base leading-relaxed text-muted">
            An AI guard buys what an agent orders, if the owner allows it. This one runs in an Intel enclave,
            a machine that not even its operator can look into. It made its key in there, and signs for
            nobody else. You do not have to believe us: your browser is checking it right now.
          </p>
        </div>

        <GuardCheck />

        <section className={split}>
          <div>
            <h2 className={heading}>Who could sign for the guard?</h2>
            <p className={`mt-4 ${text}`}>
              A wallet with Veto402 pays only if the AI guard has signed. So its key is worth stealing,
              and its owner has to be trusted. In the enclave, no person has it. The owner of the wallet
              trusts a program whose source code everybody can read.
            </p>
          </div>
          <div className="veto-panel self-start overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-xs text-muted">
                  <th className="px-4 py-3 font-medium">Where the guard runs</th>
                  <th className="px-4 py-3 font-medium">Who could sign for it</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {HOLDERS.map(({ place, holder }) => (
                  <tr key={place}>
                    <td className="px-4 py-3 text-white">{place}</td>
                    <td className={`px-4 py-3 ${holder.startsWith('Nobody') ? 'text-emerald' : 'text-muted'}`}>
                      {holder}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className={split}>
          <div>
            <h2 className={heading}>What it has done so far</h2>
            <p className={`mt-4 ${text}`}>
              Everything here is a transaction on {title}, so you can look it up without us.
            </p>
          </div>
          <ol className="veto-panel divide-y divide-line self-start">
            {LEDGER.map(({ step, text: what }) => (
              <li
                key={step}
                className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3 text-[13px]"
              >
                <span className="min-w-0 flex-1 basis-64 text-silver">{what}</span>
                <TxLink href={`${explorerUrl}/tx/${transactions[step]}`}>Transaction</TxLink>
              </li>
            ))}
          </ol>
        </section>

        <section className={split}>
          <div>
            <h2 className={heading}>What it cannot rule out</h2>
            <p className={`mt-4 ${text}`}>
              Even a fooled guard cannot pay an unknown shop or break your limits, because the contract
              refuses that by itself.
            </p>
          </div>
          <ul className="list-disc space-y-3 pl-5 text-[14px] leading-relaxed text-muted marker:text-[#69756f]">
            <li>
              Whoever can open this very machine in its data center can forge its proofs, with tools for less
              than $1,000.{' '}
              <a href="https://tee.fail" target="_blank" rel="noreferrer" className={link}>
                Researchers showed that
              </a>{' '}
              in 2025. A proof from another machine does not count, because the identity names the chip.
            </li>
            <li>
              The contract does not know whether Intel has withdrawn the chip, or lists newer software for
              the machine. The script below asks Intel.
            </li>
            <li>
              The guard reads your sentence from the ledger through a public server, and believes that
              server.
            </li>
            <li>
              The AI makes mistakes. In our tests it bought 2 of 100 offers that were close to the sentence
              but did not fit, and asked the owner about 6 more.
            </li>
            <li>
              The guard asks the shop what it sells, and believes that. A shop that you approved can lie about
              its goods.
            </li>
            <li>Nobody has audited the contracts yet, so keep the amounts small.</li>
          </ul>
        </section>

        <section className={split}>
          <div>
            <h2 className={heading}>Check it without this page</h2>
            <p className={`mt-4 ${text}`}>
              The script follows the same steps on your computer. With the last command, GitHub’s
              signature proves from which commit the program was built. The{' '}
              <a href={`${DOCS}/trust/enclave`} className={link}>
                documentation
              </a>{' '}
              explains each step, and how to run a guard of your own.
            </p>
          </div>
          <pre className="veto-panel self-start overflow-x-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-silver">
            {`git clone https://github.com/${REPO}
cd Veto402 && pnpm install && pnpm build
node scripts/check-enclave-guard.mjs

gh attestation verify oci://${image} --repo ${REPO}`}
          </pre>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
