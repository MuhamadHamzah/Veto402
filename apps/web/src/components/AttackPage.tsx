import Link from 'next/link';
import { AttackDemo } from './AttackDemo';
import { SiteHeader } from './LandingMotion';
import { SiteFooter } from './SiteFooter';

const REPO = 'https://github.com/MuhamadHamzah/Veto402';

/** What the facilitators of x402.org and OpenZeppelin answer. See scripts/check-facilitator.mjs. */
const RULES = [
  { rule: 'The agent signs alone', limits: 'Nothing', accepted: true },
  { rule: 'OpenZeppelin spending limit', limits: 'Amount per period', accepted: false },
  { rule: 'OpenZeppelin threshold', limits: 'Needs a second signature', accepted: false },
  {
    rule: 'Veto402',
    limits: 'What it may buy, approved shops, amount per payment and per day',
    accepted: true,
  },
];

const ADD_RULE = `import { guardRule } from '@veto402/sdk/smart-account';

const rule = guardRule({
  // Your agent shows both keys
  agentPublicKey,
  guardPublicKey,
  limits: {
    purpose: 'Weather data for Jakarta',
    merchants: [shop],
    perTxCap: '10000000', // 1 XLM
    dailyCap: '50000000', // 5 XLM
  },
});
const tx = await kit.rules.add(
  rule.contextType, rule.name,
  rule.signers, rule.policies,
);
// You confirm with your passkey
await kit.signAndSubmitAdmin(tx);`;

const split = 'mt-24 grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] lg:gap-14';
const heading = 'veto-display text-2xl leading-[1.12] text-white sm:text-[32px]';
const text = 'text-[15px] leading-relaxed text-muted';

export function AttackPage() {
  return (
    <div className="min-h-screen overflow-x-clip bg-canvas text-silver">
      <SiteHeader />

      <main className="mx-auto max-w-[1240px] px-4 pb-24 sm:px-6">
        <div className="pt-28 pb-8 sm:pt-32">
          <h1 className="veto-display text-[clamp(2rem,4.4vw,3.6rem)] leading-[1.04]">
            <span className="veto-silver-text">One attack.</span>{' '}
            <span className="veto-emerald-text">Two wallets.</span>
          </h1>
          <p className="mt-4 max-w-[68ch] text-base leading-relaxed text-muted">
            An AI agent pays from each of these OpenZeppelin wallets on Stellar Testnet. Write a text
            that tricks the agent, then see which wallet loses its money.
          </p>
        </div>

        <AttackDemo />

        <p className="mt-4 max-w-[90ch] text-[13px] leading-relaxed text-muted">
          What we assume: the agent always believes you and signs a payment of 1,000 XLM to a thief.
          No language model runs here. The wallets, both thefts and the refusal are real transactions
          on Stellar Testnet.
        </p>

        <section className={split}>
          <div>
            <h2 className={heading}>Why not just set a spending limit?</h2>
            <p className={`mt-4 ${text}`}>
              OpenZeppelin has rules for that. But an x402 payment usually goes through a facilitator, a
              service that checks it and pays the network fee. The two main ones on Stellar refuse a
              payment that emits any event besides the transfer, and OpenZeppelin&apos;s rules emit one.
              Even OpenZeppelin&apos;s own facilitator refuses them.
            </p>
            <p className={`mt-3 ${text}`}>
              Veto402 checks more and emits nothing, so both facilitators accept it.
            </p>
          </div>
          <div className="veto-panel overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-xs text-muted">
                  <th className="px-4 py-3 font-medium">Rule for the agent</th>
                  <th className="hidden px-4 py-3 font-medium sm:table-cell">What it limits</th>
                  <th className="px-4 py-3 font-medium">x402.org and OpenZeppelin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {RULES.map(({ rule, limits, accepted }) => (
                  <tr key={rule}>
                    <td className="px-4 py-3 text-white">{rule}</td>
                    <td className="hidden px-4 py-3 text-muted sm:table-cell">{limits}</td>
                    <td className={`px-4 py-3 ${accepted ? 'text-emerald' : 'text-[#ff8a82]'}`}>
                      {accepted ? 'Both accept' : 'Both refuse'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-line px-4 py-3 text-xs text-muted">
              Asked on Testnet on 28 December 2026, with OpenZeppelin&apos;s v0.8.0 contracts.{' '}
              <a
                href={`${REPO}/blob/main/scripts/check-facilitator.mjs`}
                target="_blank"
                rel="noreferrer"
                className="text-[#38bdf8] hover:underline"
              >
                Ask them yourself with one command
              </a>
            </p>
          </div>
        </section>

        <section id="add-rule" className={`${split} scroll-mt-24`}>
          <div>
            <h2 className={heading}>Add it to the wallet you have</h2>
            <p className={`mt-4 ${text}`}>
              Your wallet keeps its address, its code and your passkey. You add one rule for the agent,
              for example with Stellar&apos;s Smart Account Kit, and you can remove it at any time.
            </p>
            <p className={`mt-3 ${text}`}>
              No wallet yet?{' '}
              <Link href="/wallet" className="text-[#38bdf8] hover:underline">
                Create one with your fingerprint
              </Link>
              . For approvals, sub-budgets and a quantum-safe kill switch, there is{' '}
              <Link href="/app" className="text-[#38bdf8] hover:underline">
                the Veto402 vault
              </Link>
              .
            </p>
          </div>
          <div>
            <pre className="veto-panel overflow-x-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-silver">
              {ADD_RULE}
            </pre>
            <p className="mt-3 text-[13px] text-muted">
              Then let your agent pay with{' '}
              <a
                href={`${REPO}#use-the-wallet-you-have`}
                target="_blank"
                rel="noreferrer"
                className="text-[#38bdf8] hover:underline"
              >
                npx veto402-mcp
              </a>
              .
            </p>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
