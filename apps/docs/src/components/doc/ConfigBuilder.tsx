'use client';

import { useId, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { CLIENTS, configFor, isAccount, settings, type Client } from '@/lib/config';
import { NETWORKS, type NetworkName } from '@/lib/ledger';

/** Strings in green, as in the other blocks of code. */
function Coloured({ text }: { text: string }) {
  return text.split(/("[^"\n]*")/).map((piece, i) => (i % 2 ? <span key={i} className="text-[var(--code-token-string)]">{piece}</span> : piece));
}

/** Asks for the client, the network and the wallet, and writes the configuration. */
export function ConfigBuilder() {
  const [client, setClient] = useState<Client>('claude-code');
  const [network, setNetwork] = useState<NetworkName>('testnet');
  const [typed, setTyped] = useState('');
  const id = useId();
  const account = typed.trim();
  const wrong = account !== '' && !isAccount(account);
  const config = configFor(client, settings(network, wrong ? '' : account || (network === 'mainnet' ? 'C…' : '')));

  return (
    <div className="not-doc overflow-hidden rounded-xl border border-line bg-panel" data-testid="config-builder">
      <div role="group" aria-label="Client" className="flex gap-6 overflow-x-auto border-b border-line px-5 pt-3.5 sm:px-6">
        {CLIENTS.map(({ id: option, title }) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === client}
            onClick={() => setClient(option)}
            className={`-mb-px whitespace-nowrap border-b-2 pb-2.5 text-[15px] font-medium transition-colors ${
              option === client ? 'border-emerald text-white' : 'border-transparent text-muted hover:text-silver'
            }`}
          >
            {title}
          </button>
        ))}
      </div>
      <div className="grid gap-5 border-b border-line p-5 sm:grid-cols-[auto_1fr] sm:p-6">
        <fieldset>
          <legend className="text-[13px] text-muted">Network</legend>
          <div className="mt-2 flex gap-1.5">
            {(['testnet', 'mainnet'] as const).map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={name === network}
                onClick={() => setNetwork(name)}
                className={`h-11 rounded-md border px-3.5 text-[15px] transition-colors ${
                  name === network
                    ? 'border-line-strong bg-raised text-white'
                    : 'border-line text-muted hover:text-silver'
                }`}
              >
                {NETWORKS[name].title}
              </button>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor={id} className="text-[13px] text-muted">
            Address of your wallet
          </label>
          <input
            id={id}
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="C…"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-invalid={wrong}
            aria-describedby={`${id}-hint`}
            className="field mt-2 h-11 w-full px-3.5 font-mono text-[14px]"
          />
          <p id={`${id}-hint`} className={`mt-1.5 text-[13px] ${wrong ? 'text-[#ffb340]' : 'text-muted'}`}>
            {wrong
              ? 'This is not a wallet address. It starts with C and has 56 characters.'
              : network === 'mainnet'
                ? 'Real money. The server does not start paying without a wallet of yours.'
                : 'Leave it empty to try the server with a test vault of its own.'}
          </p>
        </div>
      </div>
      <figure className={`code relative ${client === 'claude-code' ? 'wraps' : ''}`}>
        <figcaption className="flex h-11 items-center border-b border-line pl-5 pr-14 text-[13px] text-muted sm:pl-6">
          {config.where}
        </figcaption>
        <CopyButton
          compact
          label="Copy the configuration"
          text={config.text}
          className="absolute right-1.5 top-1.5 h-8 w-8 text-muted hover:text-white"
        />
        <pre tabIndex={0} className="sm:!pl-6">
          <code>
            <Coloured text={config.text} />
          </code>
        </pre>
      </figure>
    </div>
  );
}
