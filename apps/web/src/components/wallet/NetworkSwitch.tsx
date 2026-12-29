import type { NetworkName } from '@veto402/sdk/smart-account';

const CHOICES: { network: NetworkName; name: string; money: string }[] = [
  { network: 'testnet', name: 'Testnet', money: 'free test money' },
  { network: 'mainnet', name: 'Mainnet', money: 'real money' },
];

/** Chooses where the wallet is. The same passkey can own one on each network. */
export function NetworkSwitch({
  network,
  disabled,
  onChange,
}: {
  network: NetworkName | undefined;
  disabled: boolean;
  onChange: (network: NetworkName) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Network"
      className="mb-4 inline-flex rounded-[6px] border border-line bg-panel p-1 text-[13px] max-sm:flex"
    >
      {CHOICES.map(({ network: choice, name, money }) => {
        const active = network === choice;
        return (
          <button
            key={choice}
            type="button"
            aria-pressed={active}
            data-testid={`wallet-${choice}`}
            disabled={disabled}
            onClick={() => !active && onChange(choice)}
            className={`flex-1 rounded-[4px] px-4 py-2 transition-colors ${
              active ? 'bg-emerald/10 text-white' : 'text-muted hover:text-white disabled:opacity-50'
            }`}
          >
            <span className="font-semibold">{name}</span>
            <span className="ml-1.5 text-xs whitespace-nowrap text-muted max-sm:block max-sm:ml-0">
              {money}
            </span>
          </button>
        );
      })}
    </div>
  );
}
