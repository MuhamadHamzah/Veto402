/** Formats an amount in the smallest unit of XLM or USDC, which both have 7 decimal places. */
export function formatAmount(units: string | bigint, symbol: string): string {
  let value: bigint;
  try {
    value = BigInt(units);
  } catch {
    return '—';
  }
  const whole = (value / 10_000_000n).toLocaleString('en-US');
  const fraction = (value % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''} ${symbol}`;
}

export const formatXlm = (stroops: string | bigint) => formatAmount(stroops, 'XLM');

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

const MINUTE = 60_000;

export function ago(at: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(at)) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

const UNIT = 10_000_000n;

/** Like `formatAmount`, but in the form that `toUnits` reads again. */
export function toDecimal(units: string | bigint): string {
  const value = BigInt(units);
  const fraction = (value % UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  return `${value / UNIT}${fraction && `.${fraction}`}`;
}

export function toUnits(text: string): bigint {
  const match = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) throw new Error('Enter an amount such as 1 or 0.25');
  return BigInt(match[1]!) * UNIT + BigInt((match[2] ?? '').padEnd(7, '0'));
}

/** Reads the limits that a person typed. Throws an error that says what is wrong with them. */
export function parseLimits(text: { perTx: string; daily: string }) {
  const perTxCap = toUnits(text.perTx);
  const dailyCap = toUnits(text.daily);
  if (dailyCap < perTxCap) throw new Error('The daily limit must be at least the payment limit');
  return { perTxCap: perTxCap.toString(), dailyCap: dailyCap.toString() };
}
