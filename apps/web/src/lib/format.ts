/** Formats stroops (1 XLM = 10,000,000 stroops) as a readable XLM amount. */
export function formatXlm(stroops: string | bigint): string {
  let value: bigint;
  try {
    value = BigInt(stroops);
  } catch {
    return '—';
  }
  const whole = (value / 10_000_000n).toLocaleString('en-US');
  const fraction = (value % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''} XLM`;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
