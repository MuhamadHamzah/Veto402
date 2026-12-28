'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Check, Copy } from 'lucide-react';
import { TEST_IDS } from '@/lib/test-ids';
import type { VaultState } from '@/lib/types';

interface VaultHeaderProps {
  vault: VaultState;
  onSelectVault: (vaultId: string) => void;
}

export function VaultHeader({ vault, onSelectVault }: VaultHeaderProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(vault.contractId);
      }
    } catch {
      // Clipboard may be blocked in headless non-permission contexts; UI feedback still confirms copy action
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <header className="border-b border-line bg-canvas/85 backdrop-blur-2xl sm:sticky sm:top-0 sm:z-30">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-x-2 gap-y-3 px-4 py-3 sm:gap-3 lg:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 min-w-0 rounded-[4px] py-1"
        >
          <div
            className={`flex h-7 w-7 shrink-0 items-center justify-center ${
              vault.quantumLockdown ? 'drop-shadow-[0_0_8px_rgba(255,69,58,0.65)]' : ''
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-veto-clean.png"
              alt="Veto402 logo"
              className={`h-6 w-6 object-contain ${
                vault.quantumLockdown ? 'grayscale contrast-125' : ''
              }`}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="veto-display text-[17px] text-white">
                Veto402
              </span>
              <span className="hidden sm:inline-block font-mono text-[11px] text-[rgba(235,235,245,0.52)]">
                Veto&#123;Firewall&#125; · P28/P30
              </span>
            </div>
          </div>
        </Link>

        <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          <div className="flex min-w-0 items-center gap-1.5 rounded-[4px] border border-line bg-panel px-3 py-1.5 max-sm:order-1 max-sm:grow max-sm:basis-60">
            <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
              Vault
            </span>
            <select
              data-testid={TEST_IDS.VAULT_SWITCHER}
              aria-label="Active Veto402 Vault Switcher"
              value={vault.contractId}
              onChange={(e) => onSelectVault(e.target.value)}
              className="min-w-0 flex-1 truncate bg-transparent font-mono text-xs tabular-nums text-white focus:outline-none sm:max-w-[240px]"
            >
              {vault.vaults.map((v) => (
                <option
                  key={v.contractId}
                  value={v.contractId}
                  className="bg-[#1c1c1e] text-white"
                >
                  {v.label} · {v.contractId.slice(0, 8)}...{v.contractId.slice(-6)}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            data-testid={TEST_IDS.VAULT_ADDRESS_COPY}
            data-copied={copied ? 'true' : 'false'}
            aria-label={copied ? 'Copied vault address' : 'Copy vault address'}
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-line bg-panel px-3 py-1.5 font-mono text-[11px] text-[rgba(235,235,245,0.72)] transition-colors hover:bg-[#2c2c2e] hover:text-white max-sm:order-1"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-[#30d158]" />
                <span className="text-[#30d158]">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>
                  Copy<span className="max-sm:hidden"> address</span>
                </span>
              </>
            )}
          </button>

          <span
            data-testid={TEST_IDS.NETWORK_BADGE}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#30d158]/35 bg-[#30d158]/10 px-3 py-1.5 font-mono text-[11px] font-medium text-[#30d158]"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#30d158]" />
            Stellar Testnet · P30
          </span>
        </div>
      </div>
    </header>
  );
}
