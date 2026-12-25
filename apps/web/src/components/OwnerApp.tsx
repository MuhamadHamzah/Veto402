'use client';

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import type * as OwnerSdk from '@veto402/sdk/owner';
import type {
  SubmittedTx,
  TestnetAssetLimit,
  TestnetVaultSnapshot,
  VaultOwner,
} from '@veto402/sdk/owner';
import { shortAddress } from '@/lib/format';

type Sdk = typeof OwnerSdk;

const KEY_STORAGE = 'veto402:owner-key';
const VAULT_STORAGE = 'veto402:owner-vault';
const UNIT = 10_000_000n;

interface VaultView extends TestnetVaultSnapshot {
  usdcLimit: TestnetAssetLimit | null;
  xlmBalance: string;
  usdcBalance: string;
}

/** A payment the vault refused, passed on by the agent in the page address. */
interface PaymentRequest {
  merchant: string;
  asset: string;
  amount: string;
  site: string;
}

function toDecimal(units: string | bigint): string {
  const value = BigInt(units);
  const fraction = (value % UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  return `${value / UNIT}${fraction && `.${fraction}`}`;
}

function toUnits(text: string): bigint {
  const match = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) throw new Error('Enter an amount such as 1 or 0.25');
  return BigInt(match[1]!) * UNIT + BigInt((match[2] ?? '').padEnd(7, '0'));
}

function readRequest(params: URLSearchParams): PaymentRequest | null {
  const merchant = params.get('merchant');
  const asset = params.get('asset');
  const amount = params.get('amount');
  if (!merchant || !asset || !amount || !/^\d{1,18}$/.test(amount)) return null;
  return { merchant, asset, amount, site: params.get('site') ?? '' };
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
      <h2 className="text-[15px] font-semibold text-white">{title}</h2>
      <div className="mt-3 space-y-3 text-[13px] leading-relaxed text-muted">{children}</div>
    </section>
  );
}

const inputClass =
  'mt-1 w-full rounded border border-line bg-canvas px-2.5 py-2 font-mono text-xs text-silver focus:border-emerald/60 focus:outline-none';
const quietButton =
  'rounded-[4px] border border-line px-3 py-2 text-xs text-silver transition-colors hover:border-white/30 hover:text-white disabled:opacity-50';

function LimitForm({
  asset,
  perTx,
  daily,
  disabled,
  submitLabel,
  onSubmit,
}: {
  asset: string;
  perTx: string;
  daily: string;
  disabled: boolean;
  submitLabel: string;
  onSubmit: (perTxCap: string, dailyCap: string) => void;
}) {
  const [values, setValues] = useState({ perTx, daily });
  const [problem, setProblem] = useState('');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      const perTxCap = toUnits(values.perTx);
      const dailyCap = toUnits(values.daily);
      if (dailyCap < perTxCap) throw new Error('The daily limit must be at least the payment limit');
      setProblem('');
      onSubmit(perTxCap.toString(), dailyCap.toString());
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="block text-xs">
          {asset} per payment
          <input
            className={inputClass}
            inputMode="decimal"
            value={values.perTx}
            onChange={(e) => setValues({ ...values, perTx: e.target.value })}
          />
        </label>
        <label className="block text-xs">
          {asset} per 24 hours
          <input
            className={inputClass}
            inputMode="decimal"
            value={values.daily}
            onChange={(e) => setValues({ ...values, daily: e.target.value })}
          />
        </label>
        <button type="submit" disabled={disabled} className={quietButton}>
          {submitLabel}
        </button>
      </div>
      {problem && <p className="mt-2 text-xs text-[#ff9f0a]">{problem}</p>}
    </form>
  );
}

export function OwnerApp() {
  const [sdk, setSdk] = useState<Sdk | null>(null);
  const [owner, setOwner] = useState<VaultOwner | null>(null);
  const [backedUp, setBackedUp] = useState(true);
  const [restoreText, setRestoreText] = useState('');
  const [vaultInput, setVaultInput] = useState('');
  const [vault, setVault] = useState<VaultView | null>(null);
  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [merchantInput, setMerchantInput] = useState('');
  const [sweepTo, setSweepTo] = useState('');
  const [freezeText, setFreezeText] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ text: string; url?: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const loadVault = useCallback(async (lib: Sdk, key: VaultOwner, contractId: string) => {
    const snapshot = await key.readOwnVault(contractId);
    const [usdcLimit, xlmBalance, usdcBalance] = await Promise.all([
      lib.readAssetLimit(contractId, lib.USDC_SAC),
      lib.readTokenBalance(contractId, lib.XLM_SAC),
      lib.readTokenBalance(contractId, lib.USDC_SAC),
    ]);
    localStorage.setItem(VAULT_STORAGE, contractId);
    setVault({ ...snapshot, usdcLimit, xlmBalance, usdcBalance });
  }, []);

  /** Runs one action, showing progress, then its result or the reason it failed. */
  const run = useCallback(async (label: string, work: () => Promise<typeof done>) => {
    setBusy(label);
    setError('');
    setDone(null);
    try {
      setDone(await work());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const lib = await import('@veto402/sdk/owner');
      setSdk(lib);
      const params = new URLSearchParams(window.location.search);
      setRequest(readRequest(params));
      const contractId = params.get('vault') ?? localStorage.getItem(VAULT_STORAGE) ?? '';
      setVaultInput(contractId);
      const saved = localStorage.getItem(KEY_STORAGE);
      if (!saved) return;
      const key = lib.VaultOwner.fromSeed(saved);
      setOwner(key);
      if (contractId) {
        await run('Reading the vault', async () => {
          await loadVault(lib, key, contractId);
          return null;
        });
      }
    })().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [loadVault, run]);

  if (!sdk) {
    return (
      <main className="mx-auto max-w-[760px] px-4 py-16 text-[13px] text-muted">
        {error || 'Loading…'}
      </main>
    );
  }

  const adoptKey = (key: VaultOwner, isNew: boolean) => {
    localStorage.setItem(KEY_STORAGE, key.seedHex);
    setOwner(key);
    setBackedUp(!isNew);
    setError('');
  };

  const downloadKey = () => {
    if (!owner) return;
    const text = `Veto402 owner key (Stellar Testnet)\n\nSecret key: ${owner.seedHex}\nPublic key: ${owner.publicKey}\n\nWhoever has the secret key controls every vault created with this public key.\nKeep this file away from the computer that runs your agent.\n`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = 'veto402-owner-key.txt';
    link.click();
    URL.revokeObjectURL(link.href);
    setBackedUp(true);
  };

  /** Signs a change, waits for the ledger, then shows the vault as it is now. */
  const change = (label: string, text: string, work: () => Promise<SubmittedTx>) =>
    run(label, async () => {
      const tx = await work();
      await loadVault(sdk, owner!, vault!.contractId);
      return { text, url: sdk.explorerTxUrl(tx.txHash) };
    });

  const config =
    owner &&
    JSON.stringify(
      {
        mcpServers: {
          veto402: {
            command: 'npx',
            args: ['-y', 'veto402-mcp'],
            env: { VETO402_OWNER_KEY: owner.publicKey },
          },
        },
      },
      null,
      2
    );

  const symbol = (asset: string) =>
    asset === sdk.XLM_SAC ? 'XLM' : asset === sdk.USDC_SAC ? 'USDC' : '';
  const requestSymbol = request ? symbol(request.asset) : '';
  const requestLimit =
    vault && requestSymbol === 'XLM' ? vault.policy : requestSymbol ? vault?.usdcLimit : undefined;
  const requestMerchantOk = Boolean(
    request && vault?.policy.allowlist.includes(request.merchant)
  );
  const requestLimitOk = Boolean(
    request && requestLimit && BigInt(requestLimit.perTxCap) >= BigInt(request.amount)
  );

  const approveRequest = (perTxCap: string, dailyCap: string) =>
    change(
      'Approving',
      'Approved. Tell your agent to try the payment again.',
      async () => {
        const id = vault!.contractId;
        if (requestSymbol === 'XLM') {
          const { allowlist } = vault!.policy;
          return owner!.updatePolicy(id, {
            perTxCap,
            dailyCap,
            allowlist: requestMerchantOk ? allowlist : [...allowlist, request!.merchant],
          });
        }
        const tx = await owner!.setAssetLimit(id, request!.asset, { perTxCap, dailyCap });
        return requestMerchantOk ? tx : owner!.addMerchant(id, request!.merchant);
      }
    );

  const atLeast = (current: string | undefined, fallback: bigint) => {
    const value = BigInt(current ?? 0);
    return toDecimal(value > fallback ? value : fallback);
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-[760px] items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-veto-clean.png" alt="" className="h-7 w-7 object-contain" />
            <span className="veto-display text-[17px] text-white">Veto402</span>
          </Link>
          <span className="text-xs text-muted">Stellar Testnet</span>
        </div>
      </header>

      <main className="mx-auto max-w-[760px] space-y-4 px-4 py-10">
        <h1 className="veto-display text-3xl text-white">Owner</h1>
        <p className="max-w-[60ch] text-[14px] leading-relaxed text-muted">
          The owner key decides which merchants your agent may pay and how much. It stays in this
          browser: the agent and our server never see it.
        </p>

        <div aria-live="polite" className="space-y-2 text-[13px]">
          {busy && <p className="text-silver">{busy}… this can take up to 30 seconds.</p>}
          {error && (
            <p role="alert" className="rounded border border-[#ff453a]/40 bg-[#ff453a]/10 p-3 text-[#ff8a82]">
              {error}
            </p>
          )}
          {done && (
            <p className="rounded border border-emerald/35 bg-emerald/10 p-3 text-emerald">
              {done.text}{' '}
              {done.url && (
                <a href={done.url} target="_blank" rel="noreferrer" className="underline">
                  View transaction
                </a>
              )}
            </p>
          )}
        </div>

        {!owner && (
          <Panel title="1. Create your owner key">
            <p>Do this on a device that does not run your agent, such as your phone.</p>
            <button
              type="button"
              className="veto-btn px-5 py-3 text-[13px]"
              onClick={() => adoptKey(sdk.VaultOwner.generate(), true)}
            >
              Create owner key
            </button>
            <form
              className="flex flex-col gap-2 pt-2 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  adoptKey(sdk.VaultOwner.fromSeed(restoreText), false);
                  setRestoreText('');
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              <label className="block flex-1 text-xs">
                Or restore one from its secret key
                <input
                  type="password"
                  autoComplete="off"
                  className={inputClass}
                  value={restoreText}
                  onChange={(e) => setRestoreText(e.target.value)}
                />
              </label>
              <button type="submit" className={quietButton}>
                Restore
              </button>
            </form>
          </Panel>
        )}

        {owner && !vault && (
          <>
            <Panel title="1. Save your owner key">
              <p>
                If you clear this browser, the key is gone and nobody can change your vault any more.
              </p>
              <button
                type="button"
                className={backedUp ? quietButton : 'veto-btn px-5 py-3 text-[13px]'}
                onClick={downloadKey}
              >
                Download backup
              </button>
            </Panel>
            <Panel title="2. Give your agent the public key">
              <p>Add this to your agent’s MCP configuration, then ask it to pay something.</p>
              <pre className="overflow-x-auto rounded border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-silver">
                {config}
              </pre>
              <button
                type="button"
                className={quietButton}
                onClick={() => {
                  void navigator.clipboard.writeText(config!).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2500);
                  });
                }}
              >
                {copied ? 'Copied' : 'Copy configuration'}
              </button>
            </Panel>
            <Panel title="3. Open your vault">
              <p>
                The agent creates the vault with its first payment. Its address is in the answer of
                the <code className="text-silver">veto402_get_policy</code> tool.
              </p>
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run('Reading the vault', async () => {
                    await loadVault(sdk, owner, vaultInput.trim());
                    return null;
                  });
                }}
              >
                <label className="block flex-1 text-xs">
                  Vault address
                  <input
                    className={inputClass}
                    placeholder="C…"
                    value={vaultInput}
                    onChange={(e) => setVaultInput(e.target.value)}
                  />
                </label>
                <button type="submit" disabled={Boolean(busy) || !vaultInput} className={quietButton}>
                  Open vault
                </button>
              </form>
            </Panel>
          </>
        )}

        {owner && vault && request && !vault.quantumLockdown && !(requestMerchantOk && requestLimitOk) && (
          <section className="rounded-[6px] border border-[#ff9f0a]/50 bg-[#ff9f0a]/[0.06] p-4 text-[13px] text-muted sm:p-5">
            <h2 className="text-[15px] font-semibold text-white">Your agent asks for approval</h2>
            <p className="mt-2 leading-relaxed">
              It wants to pay{' '}
              <strong className="text-silver">
                {requestSymbol
                  ? `${toDecimal(request.amount)} ${requestSymbol}`
                  : `${request.amount} units of an unknown asset`}
              </strong>{' '}
              to this address{request.site && `, which it says belongs to ${request.site}`}:
            </p>
            <p className="mt-2 break-all font-mono text-xs text-silver">{request.merchant}</p>
            <p className="mt-2 leading-relaxed">
              Compare the address with one from the merchant. A tricked agent can also ask for
              approval.
            </p>
            {requestSymbol ? (
              <div className="mt-4">
                <LimitForm
                  key={`${requestLimit?.perTxCap}-${requestLimit?.dailyCap}`}
                  asset={requestSymbol}
                  perTx={atLeast(requestLimit?.perTxCap, BigInt(request.amount))}
                  daily={atLeast(requestLimit?.dailyCap, BigInt(request.amount) * 10n)}
                  disabled={Boolean(busy)}
                  submitLabel="Approve merchant and limits"
                  onSubmit={(perTxCap, dailyCap) => void approveRequest(perTxCap, dailyCap)}
                />
                <p className="mt-2 text-xs">
                  The limits apply to all payments in {requestSymbol}, not only to this merchant.
                </p>
              </div>
            ) : (
              <p className="mt-3 text-[#ff9f0a]">This page can only approve XLM and USDC.</p>
            )}
            <button type="button" className={`${quietButton} mt-3`} onClick={() => setRequest(null)}>
              Ignore
            </button>
          </section>
        )}

        {owner && vault && (
          <>
            <Panel title={vault.quantumLockdown ? 'This vault is frozen' : 'Your vault'}>
              <p className="break-all font-mono text-xs text-silver">{vault.contractId}</p>
              <p>
                Holds <strong className="text-silver">{toDecimal(vault.xlmBalance)} XLM</strong> and{' '}
                <strong className="text-silver">{toDecimal(vault.usdcBalance)} USDC</strong>.{' '}
                Payments so far: {vault.paymentCount}.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={quietButton}
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void run('Reading the vault', async () => {
                      await loadVault(sdk, owner, vault.contractId);
                      return null;
                    })
                  }
                >
                  Refresh
                </button>
                {!vault.quantumLockdown && (
                  <button
                    type="button"
                    className={quietButton}
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void change('Getting test USDC', 'Added 5 test USDC to the vault.', () =>
                        owner.sendTestUsdc(vault.contractId, '5')
                      )
                    }
                  >
                    Add 5 test USDC
                  </button>
                )}
                <button type="button" className={quietButton} onClick={downloadKey}>
                  Download owner key
                </button>
                <button type="button" className={quietButton} onClick={() => setVault(null)}>
                  Setup steps
                </button>
              </div>
            </Panel>

            {!vault.quantumLockdown && (
              <>
                <Panel title="Merchants">
                  <p>The vault refuses payments to every other address.</p>
                  <ul className="divide-y divide-line border-y border-line">
                    {vault.policy.allowlist.map((merchant) => (
                      <li key={merchant} className="flex items-center justify-between gap-3 py-2">
                        <span className="min-w-0 break-all font-mono text-xs text-silver">
                          {merchant}
                          {merchant === sdk.DEMO_MERCHANT && (
                            <span className="ml-2 inline-block whitespace-nowrap font-sans text-muted">
                              Veto402 demo
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          className={quietButton}
                          disabled={Boolean(busy)}
                          aria-label={`Remove ${merchant}`}
                          onClick={() =>
                            void change(
                              'Removing the merchant',
                              `Removed ${shortAddress(merchant)}.`,
                              () => owner.removeMerchant(vault.contractId, merchant)
                            )
                          }
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                    {vault.policy.allowlist.length === 0 && (
                      <li className="py-2">No merchants. The agent cannot pay anyone.</li>
                    )}
                  </ul>
                  <form
                    className="flex flex-col gap-2 sm:flex-row sm:items-end"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const merchant = merchantInput.trim();
                      void change(
                        'Adding the merchant',
                        `Added ${shortAddress(merchant)}.`,
                        async () => {
                          const tx = await owner.addMerchant(vault.contractId, merchant);
                          setMerchantInput('');
                          return tx;
                        }
                      );
                    }}
                  >
                    <label className="block flex-1 text-xs">
                      Merchant address
                      <input
                        className={inputClass}
                        placeholder="G… or C…"
                        value={merchantInput}
                        onChange={(e) => setMerchantInput(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className={quietButton}
                      disabled={Boolean(busy) || !merchantInput.trim()}
                    >
                      Add merchant
                    </button>
                  </form>
                </Panel>

                <Panel title="Limits">
                  <LimitForm
                    key={`xlm-${vault.policy.perTxCap}-${vault.policy.dailyCap}`}
                    asset="XLM"
                    perTx={toDecimal(vault.policy.perTxCap)}
                    daily={toDecimal(vault.policy.dailyCap)}
                    disabled={Boolean(busy)}
                    submitLabel="Save"
                    onSubmit={(perTxCap, dailyCap) =>
                      void change('Saving the XLM limits', 'Saved the XLM limits.', () =>
                        owner.updatePolicy(vault.contractId, { perTxCap, dailyCap })
                      )
                    }
                  />
                  <LimitForm
                    key={`usdc-${vault.usdcLimit?.perTxCap}-${vault.usdcLimit?.dailyCap}`}
                    asset="USDC"
                    perTx={toDecimal(vault.usdcLimit?.perTxCap ?? 0n)}
                    daily={toDecimal(vault.usdcLimit?.dailyCap ?? 0n)}
                    disabled={Boolean(busy)}
                    submitLabel="Save"
                    onSubmit={(perTxCap, dailyCap) =>
                      void change('Saving the USDC limits', 'Saved the USDC limits.', () =>
                        owner.setAssetLimit(vault.contractId, sdk.USDC_SAC, { perTxCap, dailyCap })
                      )
                    }
                  />
                  <p className="text-xs">A limit of 0 stops payments in that asset.</p>
                </Panel>

                <section className="rounded-[6px] border border-[#ff453a]/35 bg-panel p-4 text-[13px] text-muted sm:p-5">
                  <h2 className="text-[15px] font-semibold text-[#ff453a]">Kill switch</h2>
                  <p className="mt-2 leading-relaxed">
                    Freezes this vault for good and sends its XLM and USDC to the address below. This
                    cannot be undone.
                  </p>
                  <form
                    className="mt-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_9rem_auto]"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void change(
                        'Freezing the vault',
                        'The vault is frozen and empty.',
                        async () => {
                          const target = sweepTo.trim();
                          const tx = await owner.triggerKillSwitch(vault.contractId, target);
                          if (BigInt(vault.usdcBalance) > 0n) {
                            await owner
                              .triggerKillSwitch(vault.contractId, target, sdk.USDC_SAC)
                              .catch((err: unknown) => {
                                throw new Error(
                                  `The vault is frozen and its XLM was sent, but its USDC was not: ${err instanceof Error ? err.message : String(err)}`
                                );
                              });
                          }
                          return tx;
                        }
                      );
                    }}
                  >
                    <label className="block text-xs">
                      Send the money to
                      <input
                        className={inputClass}
                        placeholder="G… or C…"
                        value={sweepTo}
                        onChange={(e) => setSweepTo(e.target.value)}
                      />
                    </label>
                    <label className="block text-xs">
                      Type FREEZE
                      <input
                        className={inputClass}
                        value={freezeText}
                        onChange={(e) => setFreezeText(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={Boolean(busy) || freezeText !== 'FREEZE' || !sweepTo.trim()}
                      className="rounded-[4px] bg-rose-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-40"
                    >
                      Freeze vault
                    </button>
                  </form>
                </section>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
