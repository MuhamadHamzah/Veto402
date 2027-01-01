import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Fingerprint,
  GitBranch,
  Stack,
  Terminal,
} from '@phosphor-icons/react/dist/ssr';
import { TEST_ENDS } from '@/lib/guards';
import { DOCS } from '@/lib/links';
import { SystemArchitectureExplainer } from './SystemArchitectureExplainer';
import { VetoMachine3D } from './VetoMachine3D';
import { CircuitBridge } from './CircuitBridge';
import { PipelineStageMachines } from './PipelineStageMachines';
import { PurposeDemo } from './PurposeDemo';
import { CopyCommand, ScrollProgressBar, ScrollReveal, SiteHeader } from './LandingMotion';
import { CountUpTicker, LiveSdkTerminal, SpotlightCard, StandardsTicker } from './LandingInteractive';
import { AttemptsFigure } from './AttemptsFigure';
import { HeroProof } from './HeroProof';
import { GuardTeaser } from './guard/GuardTeaser';
import { SiteFooter } from './SiteFooter';

type Contract = { name: string; role: string; id: string };
type Proof = { label: string; hash: string; refused?: boolean };

/** Written by scripts/launch-mainnet.mjs and scripts/mainnet-proof.mjs, see docs/mainnet.json. */
const MAINNET_CONTRACTS: Contract[] = [
  {
    name: 'veto-policy',
    role: 'The owner\'s sentence, the approved shops and the limits, for every wallet',
    id: 'CAEGMCX54GCVN3ZTKQEELYCA43OJXRS3ZVZW4ULMR2M5NMAFPR6VNMSU',
  },
  {
    name: 'veto-mldsa-verifier',
    role: 'Checks the AI guard\'s post-quantum signature',
    id: 'CBYOPHOZ3JF4TZT3VCOEU4VHQMG52COXUM34JXPFDGHWQ5ZHMQ5C43CO',
  },
  {
    name: 'veto-enclave-verifier',
    role: 'Checks Intel\'s proof that nobody has the key of our AI guard',
    id: 'CCQKSJQUPWKB2X3I4QAWAQCYZNCBOH6MTTM44TCWS6GRXIBCTWYWAUPY',
  },
  {
    name: 'The first wallet',
    role: 'OpenZeppelin\'s smart account, unchanged. It holds the money',
    id: 'CA327RJUUQTUSBYS5ANBXHNLDFHHUO24QYJS4U3LRUGWGIYB2662R2T5',
  },
];

const PURCHASE_TX = '1ff5218340591cd387f6830f55553cb6616ca990c274b9e89ee6342375e911fc';

const MAINNET_TXS: Proof[] = [
  {
    label: 'The owner wrote “Weather data”, but the agent wants something else. The guard does not sign',
    hash: '329a6ba3b421df5bda7c50008091c2b7d358ba688ccd16454b3ec45e4e6d606b',
    refused: true,
  },
  {
    label: 'The owner writes what the agent may buy at stellar.org\'s x402 demo',
    hash: 'ad1a7ec14adbf53c23b2e724fcac1a3617e94e4417bea4bd0a8d0221650e94c7',
  },
  { label: 'The agent buys it there with real USDC', hash: PURCHASE_TX },
  {
    label: 'Theft of all the money, signed by the agent and the AI guard',
    hash: 'e981ce7f57a0ca8a24d7580e2b2a92a841cdb111ecead18bc22409d16a97e639',
    refused: true,
  },
  {
    label: 'The contract checks Intel\'s proof that our AI guard made its key in an enclave',
    hash: 'd3f5b348f0dc08f272774f2f545d396fbc0e67599c887b98043dc63f16605f02',
  },
  {
    label: 'The owner lets an agent buy one thing, but only through that guard',
    hash: '6b3464dbbfe03b0a8366e877ba66c392ae8be28830705abc1de940894469554d',
  },
  {
    label: 'The agent orders it. The guard asks the shop itself and buys it with real USDC',
    hash: 'a4eff88616784d2a505bee17f576f8d22171376a113bae2dc66a302b1defdde3',
  },
  {
    label: 'Somebody with everything from the agent\'s machine tries to pay without the enclave',
    hash: '67c6dd74e5af739c2326205423402cfef8eecbb703bd4e8a3e6906fdbef7385a',
    refused: true,
  },
];

const TESTNET_CONTRACTS: Contract[] = [
  {
    name: 'veto-policy',
    role: 'The rule for an OpenZeppelin wallet you already have',
    id: 'CA56RUULOEAPX2YOW34Y5TAFXTIQHT6PVV4BLC7KEZ6HHYQBAOWX6YXN',
  },
  {
    name: 'veto-vault',
    role: '3-Tier Quantum-Safe Smart Vault (CAP-84 / CAP-88)',
    id: 'CB3BY3GI2UBHTZDBMJSYK3LUZHX5BU6Q4QVKTCMSDDUHUNGA6PVSBZDL',
  },
  {
    name: 'veto-mldsa-verifier',
    role: 'CAP-87 33B Hash-Committed Verifier',
    id: 'CCV26UVUPAADSCW7XKZHGUMBH4PNOPXDHTXJFFBYPNIHRRVE27KWBEBC',
  },
  {
    name: 'veto-fleet-factory',
    role: 'CAP-85 ExternalRef One-Tx Fleet Factory',
    id: 'CDFUVRXENYHX3CLJ3J4HAVL2IQ6LSK2T2HGRTJP4UW45QKW6WLPEHZJG',
  },
];

const WAYS_TO_USE = [
  {
    title: 'A new wallet',
    text: 'Made with your fingerprint, for free test money or for real USDC. There is no seed phrase and nothing to install.',
    points: [
      'OpenZeppelin\'s smart account, unchanged',
      'Only shops you approved, with a limit per payment and per day',
      'The AI guard has to sign every agent payment',
    ],
    link: 'Create a wallet',
    href: '/wallet',
  },
  {
    title: 'Your OpenZeppelin wallet',
    text: 'Add one rule for your agent and confirm it with your passkey. The wallet keeps its address and its code.',
    points: [
      'The same checks as in a new wallet',
      'You can remove the rule at any time',
      'Works with x402 facilitators, which refuse OpenZeppelin\'s own spending limit',
    ],
    link: 'Add the rule',
    href: '/attack#add-rule',
  },
  {
    title: 'A Veto402 vault',
    text: 'A contract made for agents, with the same two checks, for when you need more control. On Testnet only.',
    points: [
      'A person approves larger payments with a passkey',
      'Each agent gets its own budget',
      'A quantum-safe key can freeze everything and move the money out',
    ],
    link: 'Open the control plane',
    href: '/app',
  },
];

const THEFT_TX = 'f13a0687bd6ad4baf8a8403c44e600a2f0dc21e9d638340dcc429aa22db2d6f8';

const TESTNET_TXS: Proof[] = [
  {
    label: 'The owner writes what the agent may buy at stellar.org\'s x402 demo',
    hash: '37d4f22769b9d9179f8ad12fe59faa52ad008e33180df83d94ed49b7ebde3184',
  },
  {
    label: 'The agent buys it there, through the official facilitator',
    hash: 'c4b4c0668b275122e95ee2aa8fabd04ea5410dbecde555ccc2fc4c44217e30ee',
  },
  {
    label: 'Trading signals from an approved shop, when the owner wrote “Weather data”',
    hash: '72e43b4bbdcb31a99109807d2236479926d4fd7db86e543053f32dc217b4f993',
    refused: true,
  },
  {
    label: 'The agent\'s key alone, as if it were stolen, tries to pay an approved shop',
    hash: 'e6f1c6be022c36a7d08e7303bc877f51e77409626751a6999439eee521f5f2ee',
    refused: true,
  },
  {
    label: 'An agent with a Veto402 vault pays the same x402 demo in test USDC',
    hash: 'd3de639b5c58f58441ea3e0e0db747cbccc8653ca55a56f052a4595b3991e74c',
  },
  {
    label: 'The same shop, paid from a wallet that was made with a passkey on this site',
    hash: '10c1b03bd9650dd139cd3fbe0c32e2adbbab0eab9120791180fec891547bdeb7',
  },
  {
    label: 'A wallet made with Stellar\'s Smart Account Kit pays under Veto402, through x402.org',
    hash: 'cbc10a636433148b9505565cd16a109415034ae5486b91bfc65290781f3e3c96',
  },
  {
    label: 'An OpenZeppelin wallet pays under Veto402, through OpenZeppelin\'s own facilitator',
    hash: '50b9e7d7e2ec7268c794511ac7af574a127044a72bf7364f8d6219c3aff521b0',
  },
  {
    label: 'Theft of 1,000 XLM from an OpenZeppelin wallet, signed by the agent and the AI guard',
    hash: 'ec406a428609825d5fa43abb054b32b3fc9c728ddb968b633103ce0d9694342f',
    refused: true,
  },
  {
    label: 'Theft of 5 XLM from a Veto402 vault, signed by the agent and the AI guard',
    hash: THEFT_TX,
    refused: true,
  },
  {
    label: 'Payment sent without the AI co-signature',
    hash: '9f0fcf3c4e1653e09397d5a29949f709478cff55ce94988f309bdf2b266c045f',
    refused: true,
  },
  {
    label: 'Fleet Deploy (v1 vault)',
    hash: '33d958187263efa5fa00941a638de27d951cbe59e4b4d68949788174c1b58437',
  },
  {
    label: 'Approved x402 Payment (ML-DSA-44 co-sig)',
    hash: '6f6a83a3621c7c10932298b9a4c93fc40fbd50191c388a8a7254ab483759d8b8',
  },
  {
    label: 'Larger payment approved by a person with a passkey (ML-DSA-44 co-sig)',
    hash: '1e754cff021b614257a9417ad79766bf0b461ec8b988545d33bfbbd42de582c5',
  },
  {
    label: 'Sub-Budget Muxed (W... CAP-84)',
    hash: '86a0fc0e7d4ff401d57e0b3106a68c421cbed97c992283463e4b0c3b5d95f7ac',
  },
  {
    label: 'Fleet Upgrade (CAP-85 v1 → v2)',
    hash: '8812687ff5a13923cc7f7ed813e3634978e8bdf46f1ba3523317394561332eb5',
  },
  {
    label: 'Quantum Kill-Switch (veto402:killswitch:v1)',
    hash: 'c10f8ba62d901729e2721d1ae49d1a2296cdc2622f4f787862d93a6769751658',
  },
];

/** The contracts and transactions on one network, each with a link to a public explorer. */
function Proofs({
  title,
  text,
  explorer,
  contracts,
  transactions,
}: {
  title: string;
  text: string;
  explorer: 'public' | 'testnet';
  contracts: Contract[];
  transactions: Proof[];
}) {
  const link = (kind: 'contract' | 'tx', id: string) => ({
    href: `https://stellar.expert/explorer/${explorer}/${kind}/${id}`,
    target: '_blank',
    rel: 'noreferrer',
  });
  return (
    <div className="mt-12">
      <h3 className="veto-display text-xl text-white sm:text-2xl">{title}</h3>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{text}</p>
      <div
        className={`mt-5 grid grid-cols-1 gap-3 ${
          contracts.length === 3 ? 'md:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-4'
        }`}
      >
        {contracts.map((c, idx) => (
          <ScrollReveal key={c.id} delay={idx * 70}>
            <SpotlightCard glowColor="rgba(167, 139, 250, 0.16)" className="h-full">
              <a {...link('contract', c.id)} className="block h-full p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-semibold text-white">{c.name}</span>
                  <ArrowUpRight
                    size={15}
                    weight="duotone"
                    className="text-[rgba(235,235,245,0.45)] transition-colors group-hover:text-white"
                  />
                </div>
                <div className="mt-1.5 text-xs leading-relaxed text-muted">{c.role}</div>
                <div className="mt-3 truncate font-mono text-[11px] text-[#a78bfa]">{c.id}</div>
              </a>
            </SpotlightCard>
          </ScrollReveal>
        ))}
      </div>

      <ScrollReveal delay={160}>
        <div className="veto-panel mt-3">
          <table className="block w-full border-collapse text-left text-[13px] md:table">
            <thead className="hidden md:table-header-group">
              <tr className="border-b border-white/[0.08] text-xs text-muted">
                <th className="px-5 py-3.5 font-medium">What it proves</th>
                <th className="px-5 py-3.5 font-medium">Transaction</th>
                <th className="px-5 py-3.5 font-medium">Result</th>
                <th className="px-5 py-3.5 text-right font-medium">Explorer</th>
              </tr>
            </thead>
            <tbody className="block divide-y divide-white/[0.05] md:table-row-group">
              {transactions.map(({ label, hash, refused }) => (
                <tr
                  key={hash}
                  className="grid grid-cols-[1fr_auto] items-center gap-y-2 px-5 py-3.5 transition-colors hover:bg-white/[0.025] md:table-row"
                >
                  <td className="col-span-2 text-white md:px-5 md:py-3.5">{label}</td>
                  <td className="hidden px-5 py-3.5 font-mono text-xs text-muted md:table-cell">
                    {hash.slice(0, 14)}...{hash.slice(-10)}
                  </td>
                  <td className="md:px-5 md:py-3.5">
                    <span
                      className={`whitespace-nowrap rounded-[3px] border px-2 py-0.5 font-mono text-[11px] ${
                        refused
                          ? 'border-[#ff453a]/35 bg-[#ff453a]/10 text-[#ff453a]'
                          : 'border-[#30d158]/35 bg-[#30d158]/10 text-[#30d158]'
                      }`}
                    >
                      {refused ? 'FAILED, as intended' : 'SUCCESS'}
                    </span>
                  </td>
                  <td className="text-right md:px-5 md:py-3.5">
                    <a
                      {...link('tx', hash)}
                      className="inline-flex items-center gap-1 text-[#38bdf8] hover:underline"
                    >
                      Inspect
                      <ArrowUpRight size={13} weight="duotone" />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ScrollReveal>
    </div>
  );
}

export function LandingPage() {
  return (
    <div className="relative min-h-screen overflow-x-clip bg-canvas text-silver">
      <ScrollProgressBar />
      <SiteHeader />

      {/* Hero: message, then the machine, whose output feeds the three layer cards */}
      <section className="relative pt-28 sm:pt-32">
        <div aria-hidden="true" className="veto-grid pointer-events-none absolute inset-x-0 top-0 h-[1000px]" />

        <div className="veto-hero-enter relative mx-auto max-w-[1240px] px-4 text-center sm:px-6">
          <h1 className="veto-display text-[clamp(2.1rem,4.7vw,4.1rem)] leading-[1.04]">
            <span className="veto-silver-text block pb-[0.14em]">Your agent buys what you wrote.</span>
            <span className="veto-emerald-text -mt-[0.1em] block pb-[0.14em]">Nothing else.</span>
          </h1>
          <p className="mx-auto mt-5 max-w-[620px] text-balance text-base leading-relaxed text-muted sm:text-[17px]">
            Write in one sentence what your AI agent may buy. An AI guard asks the{' '}
            <span className="text-silver">x402</span> shop itself and pays only what fits. If it is not sure,
            it asks you. The contract on Stellar refuses all other payments, and your limits hold even when
            the AI is wrong.
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <Link href="/attack" className="veto-btn px-6 py-3.5 text-sm">
              Trick our AI
              <ArrowRight size={16} weight="bold" />
            </Link>
            <Link
              href="/wallet"
              className="inline-flex items-center gap-2 rounded-[4px] border border-[var(--line-strong)] bg-panel px-5 py-[13px] text-sm font-semibold text-white transition-colors hover:border-emerald"
            >
              <Fingerprint size={18} weight="duotone" className="text-emerald" />
              Create a wallet
            </Link>
          </div>
          <HeroProof purchaseUrl={`https://stellar.expert/explorer/public/tx/${PURCHASE_TX}`} />
        </div>

        <div
          className="veto-hero-enter relative mx-auto mt-10 max-w-[1240px] px-4 sm:px-6"
          style={{ animationDelay: '120ms' }}
        >
          <VetoMachine3D />
        </div>

        {/* Stem from the centred machine into the circuit's origin node */}
        <div
          className="relative mx-auto -mt-6 hidden h-10 w-[2px] bg-gradient-to-b from-[#30d158]/45 to-[#30d158] lg:block"
          aria-hidden="true"
        />
        <CircuitBridge />

        <div className="relative mx-auto max-w-[1240px] px-4 pt-8 pb-20 sm:px-6 lg:pt-0">
          <PipelineStageMachines />
        </div>
      </section>

      <StandardsTicker />

      <section id="purpose" className="relative scroll-mt-16">
        <div className="mx-auto max-w-[1240px] px-4 pt-20 sm:px-6 lg:pt-28">
          <ScrollReveal>
            <div className="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
              <h2 className="veto-display text-3xl leading-[1.08] text-white sm:text-[44px]">
                Write your own rule and test it
              </h2>
              <p className="max-w-xl text-base leading-relaxed text-muted">
                Most wallets limit how much an agent may pay, and to whom. This one also knows what the
                money is for. Change the sentence and watch what the AI guard buys.
              </p>
            </div>
          </ScrollReveal>
          <ScrollReveal delay={100}>
            <div className="mt-10">
              <PurposeDemo />
            </div>
          </ScrollReveal>
        </div>
      </section>

      <section id="architecture" className="relative scroll-mt-16">
        <div className="mx-auto max-w-[1240px] px-4 py-20 sm:px-6 lg:py-28">
          <ScrollReveal>
            <div className="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
              <h2 className="veto-display text-3xl leading-[1.08] text-white sm:text-[44px]">
                Fool the AI. The vault still refuses.
              </h2>
              <p className="max-w-xl text-base leading-relaxed text-muted">
                Every payment needs a quantum-safe{' '}
                <span className="whitespace-nowrap">co-signature</span> from the AI guard, and the vault
                checks for it on-chain. If the guard is fooled too, the vault still pays only merchants you
                approved, within your limits.{' '}
                <a
                  href={`https://stellar.expert/explorer/testnet/tx/${THEFT_TX}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[#38bdf8] hover:underline"
                >
                  See a theft fail with both signatures
                </a>
              </p>
            </div>
          </ScrollReveal>

          {/* Verified KPI Strip with resetting scroll-triggered CountUpTicker */}
          <ScrollReveal delay={100}>
            <div className="mt-12 grid grid-cols-2 gap-px overflow-hidden rounded-[6px] border border-line bg-[#1a1f1d] lg:grid-cols-4">
              <div className="bg-panel p-5 sm:p-6">
                <div className="text-[13px] text-muted">
                  Attacks the AI blocks
                </div>
                <div className="veto-display mt-2 text-3xl text-white sm:text-[40px]">
                  <CountUpTicker target={96.3} decimals={1} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">%</span>
                </div>
                <div className="mt-1.5 text-xs leading-relaxed text-muted">
                  Of 1,169 attacks it was not trained on. The vault is there for the rest
                </div>
              </div>
              <div className="bg-panel p-5 sm:p-6">
                <div className="text-[13px] text-muted">
                  Wrong purchases the AI refuses
                </div>
                <div className="veto-display mt-2 text-3xl text-white sm:text-[40px]">
                  <CountUpTicker target={99.1} decimals={1} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">%</span>
                </div>
                <div className="mt-1.5 text-xs leading-relaxed text-muted">
                  Of 3,776 that did not fit the sentence. It also refuses some that do fit, and asks you
                </div>
              </div>
              <div className="bg-panel p-5 sm:p-6">
                <div className="text-[13px] text-muted">
                  Typical check time
                </div>
                <div className="veto-display mt-2 text-3xl text-[#30d158] sm:text-[40px]">
                  <CountUpTicker target={16} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">ms</span>
                </div>
                <div className="mt-1.5 text-xs leading-relaxed text-muted">
                  For both AI models together, back to back on a laptop CPU and without API keys
                </div>
              </div>
              <div className="bg-panel p-5 sm:p-6">
                <AttemptsFigure>
                  <div className="text-[13px] text-muted">
                    Proof transactions
                  </div>
                  <div className="veto-display mt-2 text-3xl text-white sm:text-[40px]">
                    <CountUpTicker target={MAINNET_TXS.length + TESTNET_TXS.length} />
                  </div>
                  <div className="mt-1.5 text-xs leading-relaxed text-muted">
                    {MAINNET_TXS.length} on Stellar Mainnet, the others on Testnet.{' '}
                    {[...MAINNET_TXS, ...TESTNET_TXS].filter((tx) => tx.refused).length} are refusals, as
                    intended
                  </div>
                </AttemptsFigure>
              </div>
            </div>
          </ScrollReveal>

          <ScrollReveal delay={180}>
            <div id="architecture-walkthrough" className="mt-8 scroll-mt-24">
              <SystemArchitectureExplainer />
            </div>
          </ScrollReveal>
        </div>
      </section>

      <section id="guard" className="relative scroll-mt-16 border-t border-line">
        <div className="mx-auto grid max-w-[1240px] gap-10 px-4 py-20 sm:px-6 lg:grid-cols-2 lg:items-center lg:gap-16 lg:py-28">
          <ScrollReveal>
            <h2 className="veto-display text-3xl leading-[1.08] text-white sm:text-[44px]">
              Nobody has the key of our guard. Not even us.
            </h2>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-muted">
              Whoever has the key of the AI guard could sign without the AI. Ours made its key in an Intel
              enclave, a machine that not even its operator can look into. A contract on Stellar checks the
              proof of that, from Intel&apos;s root key down to the program.
            </p>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-muted">
              It gives its signature to nobody, not even to your agent. It goes to the shop and buys by
              itself. So whoever takes over the computer of your agent still cannot order what you did not
              allow.
            </p>
            <p className="mt-4 flex items-center gap-2 text-[13px] text-silver">
              <Check size={16} weight="bold" className="shrink-0 text-emerald" />
              Our test with real money: 30 December 2026 to {TEST_ENDS}
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-4 text-sm">
              <Link href="/guard" className="veto-btn px-5 py-3 text-[13px]">
                Try to forge the proof
                <ArrowRight size={14} weight="bold" />
              </Link>
              <Link href="/attack#computer" className="text-[#38bdf8] hover:underline">
                Take over the agent&apos;s computer
              </Link>
              <a href={`${DOCS}/trust/enclave`} className="text-[#38bdf8] hover:underline">
                Run your own
              </a>
            </div>
          </ScrollReveal>
          <ScrollReveal delay={100}>
            <GuardTeaser />
          </ScrollReveal>
        </div>
      </section>

      <section id="wallets" className="relative scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-[1240px] px-4 py-20 sm:px-6 lg:py-28">
          <ScrollReveal>
            <h2 className="veto-display max-w-3xl text-3xl leading-[1.08] text-white sm:text-[44px]">
              Start with a fingerprint, or use the wallet you have
            </h2>
          </ScrollReveal>
          <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-3">
            {WAYS_TO_USE.map(({ title, text, points, link, href }, idx) => (
              <ScrollReveal key={title} delay={80 * (idx + 1)}>
                <SpotlightCard glowColor="rgba(48, 209, 88, 0.18)" className="h-full p-6">
                  <div className="flex h-full flex-col">
                    <h3 className="text-lg font-semibold text-white">{title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-muted">{text}</p>
                    <ul className="mt-5 mb-6 space-y-2.5 text-sm leading-relaxed text-silver">
                      {points.map((point) => (
                        <li key={point} className="flex gap-2.5">
                          <Check size={16} weight="bold" className="mt-1 shrink-0 text-emerald" />
                          {point}
                        </li>
                      ))}
                    </ul>
                    <Link
                      href={href}
                      className="mt-auto inline-flex items-center gap-1.5 self-start text-sm text-[#38bdf8] hover:underline"
                    >
                      {link}
                      <ArrowRight size={14} weight="bold" />
                    </Link>
                  </div>
                </SpotlightCard>
              </ScrollReveal>
            ))}
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm text-muted">
            Claude, Cursor and any other MCP client can pay from each of them.
            <CopyCommand command="npx veto402-mcp" />
          </div>
        </div>
      </section>

      {/* Band 3: Asymmetric Bento Grid — Protocol Primitives */}
      <section id="primitives" className="relative scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-[1240px] px-4 py-20 sm:px-6 lg:py-28">
          <ScrollReveal>
            <h2 className="veto-display max-w-3xl text-3xl leading-[1.08] text-white sm:text-[44px]">
              Built on Stellar&apos;s newest protocol features
            </h2>
          </ScrollReveal>

          {/* Row 1: 2fr + 1fr */}
          <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-3">
            <ScrollReveal delay={80} className="lg:col-span-2">
              <SpotlightCard glowColor="rgba(167, 139, 250, 0.18)" className="h-full p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2.5 text-[15px] font-semibold text-white">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-[#a78bfa]/12 text-[#c4b5fd] ring-1 ring-[#a78bfa]/25">
                      <Fingerprint size={16} weight="duotone" />
                    </span>
                    ML-DSA verifier
                  </span>
                  <span className="font-mono text-xs text-[#a78bfa]">
                    CAP-87 · FIPS 204
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  OpenZeppelin <code className="font-mono text-white">stellar-accounts</code> v0.8.0
                  limits external signer keys to 256 bytes (<code className="font-mono text-white">KeyDataTooLarge = 3013</code>),
                  blocking raw ML-DSA-44/65/87 keys (1,312–2,592 bytes). Veto402 stores a 33-byte
                  hash commitment and verifies full signatures natively on-chain.
                </p>
                <pre className="mt-4 overflow-x-auto rounded-[4px] border border-line bg-canvas p-3.5 font-mono text-[11px] leading-relaxed text-silver sm:text-xs">
{`// keyData, 33 bytes (OZ allows 256):
// alg_id || sha256(public_key)
env.crypto().ml_dsa_65_verify(
  &public_key,         // 1,952 bytes
  &auth_digest.into(), // 32 bytes
  &signature,          // 3,309 bytes
  // CAP-87 domain separation
  b"veto402:killswitch:v1",
);`}
                </pre>
              </SpotlightCard>
            </ScrollReveal>

            <ScrollReveal delay={160}>
              <SpotlightCard glowColor="rgba(56, 189, 248, 0.18)" className="h-full p-6">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2.5 text-[15px] font-semibold text-white">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-[#38bdf8]/12 text-[#7dd3fc] ring-1 ring-[#38bdf8]/25">
                      <GitBranch size={16} weight="duotone" />
                    </span>
                    Fleet factory
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  Every vault deploys from a shared <code className="font-mono text-white">ExternalRef</code> tag.
                  One transaction upgrades the entire fleet from v1 to v2 while preserving sub-budget state.
                </p>
                <div className="mt-4 space-y-2 border-t border-white/[0.07] pt-3 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-[rgba(235,235,245,0.45)]">VAULT_1</span>
                    <span className="text-[#30d158]">version() === 2</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[rgba(235,235,245,0.45)]">VAULT_2</span>
                    <span className="text-[#30d158]">version() === 2</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[rgba(235,235,245,0.45)]">CAP-88 Guard</span>
                    <span className="text-white">Ledger + Sec window</span>
                  </div>
                </div>
              </SpotlightCard>
            </ScrollReveal>
          </div>

          {/* Row 2: 1fr + 2fr */}
          <div id="sdk" className="mt-4 grid scroll-mt-24 grid-cols-1 gap-4 lg:grid-cols-3">
            <ScrollReveal delay={100}>
              <SpotlightCard glowColor="rgba(255, 159, 10, 0.18)" className="h-full p-6">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2.5 text-[15px] font-semibold text-white">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-[#ff9f0a]/12 text-[#ffb340] ring-1 ring-[#ff9f0a]/25">
                      <Stack size={16} weight="duotone" />
                    </span>
                    Agent sub-budgets
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  Give every autonomous agent its own SEP-23 <code className="font-mono text-white">W...</code>{' '}
                  muxed contract deposit address on a single omnibus vault with isolated reservation accounting.
                </p>
                <div className="mt-4 rounded-[4px] border border-line bg-canvas p-3 font-mono text-[10px] text-[rgba(235,235,245,0.72)]">
                  <div>encodeMuxedAddress(vaultId, 101n)</div>
                  <div className="mt-1 text-[#ff9f0a]">→ W... · cap 1,000,000 stroops</div>
                </div>
              </SpotlightCard>
            </ScrollReveal>

            <ScrollReveal delay={180} className="lg:col-span-2">
              <SpotlightCard glowColor="rgba(48, 209, 88, 0.18)" className="h-full p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2.5 text-[15px] font-semibold text-white">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-[#30d158]/12 text-[#30d158] ring-1 ring-[#30d158]/25">
                      <Terminal size={16} weight="duotone" />
                    </span>
                    @veto402/sdk + veto402-mcp
                  </span>
                  <span className="font-mono text-xs text-[rgba(235,235,245,0.45)]">
                    No secrets needed
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  Reusable TypeScript SDK (<code className="font-mono text-white">MldsaSigner</code>,{' '}
                  <code className="font-mono text-white">VetoPolicyClient</code>,{' '}
                  <code className="font-mono text-white">VetoGuardClient</code>,{' '}
                  <code className="font-mono text-white">VetoX402Client</code>) plus a stdio MCP server exposing{' '}
                  <code className="font-mono text-white">veto402_get_policy</code>,{' '}
                  <code className="font-mono text-white">veto402_check_risk</code>, and{' '}
                  <code className="font-mono text-white">veto402_pay_x402</code>.
                </p>
                <LiveSdkTerminal />
                <p className="mt-4 text-sm leading-relaxed text-muted">
                  The vault pays only the merchants you approve, with a key that your agent never sees.{' '}
                  <Link href="/owner" className="text-[#38bdf8] hover:underline">
                    Create your owner key
                  </Link>{' '}
                  or{' '}
                  <a href={DOCS} className="text-[#38bdf8] hover:underline">
                    read the documentation
                  </a>
                </p>
              </SpotlightCard>
            </ScrollReveal>
          </div>
        </div>
      </section>

      {/* Band 4: Proofs */}
      <section id="proofs" className="relative scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-[1240px] px-4 py-20 sm:px-6 lg:py-28">
          <ScrollReveal>
            <h2 className="veto-display max-w-3xl text-3xl leading-[1.08] text-white sm:text-[44px]">
              Check every claim on Stellar
            </h2>
          </ScrollReveal>
          <Proofs
            title="On Mainnet, with real money"
            text="Our three contracts hold no money and nobody can change them. We audited them ourselves, but nobody outside has yet, so keep the amounts small."
            explorer="public"
            contracts={MAINNET_CONTRACTS}
            transactions={MAINNET_TXS}
          />
          <Proofs
            title="On Testnet"
            text="The vaults and the control plane run here, with free test money."
            explorer="testnet"
            contracts={TESTNET_CONTRACTS}
            transactions={TESTNET_TXS}
          />
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
