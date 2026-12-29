'use client';

import { useState } from 'react';
import type { NetworkName, PaymentLimits } from '@veto402/sdk/smart-account';
import { DOCS } from '@/lib/links';
import { mcpConfig } from '@/lib/mcp-config';
import { CopyButton } from '../ui';
import { AllowanceForm } from './AllowanceForm';

const SITE = 'https://www.veto402.tech';
/** A shop of the Stellar Development Foundation. It takes 0.01 USDC. */
const MAINNET_SHOP = 'https://stellar.org/x402-demo/api/protected/mainnet';

/** Lets the visitor choose between an agent of ours and one of their own. */
export function AddAgent({
  wallet,
  network,
  demo,
  shopNames,
  disabled,
  onAllowDemo,
}: {
  wallet: string;
  network: NetworkName;
  /** What to suggest for our agent. Missing if it already has an allowance. */
  demo?: PaymentLimits;
  shopNames: Record<string, string>;
  disabled: boolean;
  onAllowDemo: (limits: PaymentLimits) => void;
}) {
  const [choice, setChoice] = useState<'demo' | 'own'>('demo');
  const own = choice === 'own' || !demo;
  const { origin } = window.location;
  const config = mcpConfig({
    VETO402_ACCOUNT: wallet,
    ...(network !== 'testnet' && { VETO402_NETWORK: network }),
    // Passkeys work only on the site that made them, so the agent has to link to that site.
    ...(origin !== SITE && { VETO_OWNER_URL: `${origin}/owner` }),
  });
  const tab = (active: boolean) =>
    `flex-1 rounded-[4px] border px-3 py-2.5 text-[13px] font-semibold transition-colors ${
      active ? 'border-emerald/50 bg-emerald/10 text-white' : 'border-line text-muted hover:text-white'
    }`;

  return (
    <section className="rounded-[6px] border border-line bg-panel p-5 text-[13px] leading-relaxed text-muted">
      <h2 className="text-[15px] font-semibold text-white">
        {demo ? 'Give an agent an allowance' : 'Connect your own agent'}
      </h2>
      {demo && (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            aria-pressed={!own}
            className={tab(!own)}
            onClick={() => setChoice('demo')}
          >
            Try our demo agent
          </button>
          <button
            type="button"
            aria-pressed={own}
            className={tab(own)}
            onClick={() => setChoice('own')}
          >
            Connect your own
          </button>
        </div>
      )}
      {own ? (
        <ol className="mt-4 list-decimal space-y-3 pl-4">
          <li>
            Add this to Claude, Cursor or another MCP client (
            <a
              href={`${DOCS}/guides/connect-agent`}
              target="_blank"
              rel="noreferrer"
              className="text-silver underline underline-offset-2 hover:text-white"
            >
              where it goes
            </a>
            ):
            <pre className="my-2 rounded border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-silver">
              {config}
            </pre>
            <CopyButton text={config}>Copy configuration</CopyButton>
          </li>
          <li>
            Ask your agent to pay something, for example:{' '}
            <span className="text-silver">
              {network === 'mainnet'
                ? `“Pay 0.01 USDC for ${MAINNET_SHOP} with veto402.”`
                : `“Pay for the weather data at ${origin}/api/x402/approved with veto402.”`}
            </span>
          </li>
          <li>It answers with a link to this page. Open it and allow the payment with your passkey.</li>
        </ol>
      ) : (
        <div className="mt-4 space-y-3">
          <p>
            It runs on our server and wants to buy weather data. You decide what it may pay. After that,
            try to make it steal.
          </p>
          <AllowanceForm
            asset="XLM"
            initial={demo}
            shopNames={shopNames}
            disabled={disabled}
            submitLabel="Allow with passkey"
            onSubmit={onAllowDemo}
          />
        </div>
      )}
    </section>
  );
}
