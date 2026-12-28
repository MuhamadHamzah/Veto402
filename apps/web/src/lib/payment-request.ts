/** A payment that was refused. The agent passes it on in the address of the owner's page. */
export interface PaymentRequest {
  merchant: string;
  asset: string;
  amount: string;
  site: string;
  /** What the shop says it sells. */
  item?: string;
  /** What the owner allowed when the AI guard found that this item does not fit. */
  purpose?: string;
}

export function readPaymentRequest(params: URLSearchParams): PaymentRequest | null {
  const merchant = params.get('merchant');
  const asset = params.get('asset');
  const amount = params.get('amount');
  if (!merchant || !asset || !amount || !/^\d{1,18}$/.test(amount)) return null;
  const text = (name: string) => params.get(name)?.slice(0, 200) || undefined;
  return { merchant, asset, amount, site: params.get('site') ?? '', item: text('item'), purpose: text('purpose') };
}

/** Limits in one asset, and what still counts against the daily one. */
export interface SpendingLimits {
  perTxCap: string;
  dailyCap: string;
  spentInWindow: string;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);

/** Raises the limits just enough for one more payment. New ones allow ten such payments a day. */
export function raiseLimits(current: SpendingLimits | undefined, amount: string) {
  const { perTxCap = 0, dailyCap = 0, spentInWindow = 0 } = current ?? {};
  const payment = BigInt(amount);
  const daily = BigInt(dailyCap) || payment * 10n;
  return {
    perTxCap: max(BigInt(perTxCap), payment).toString(),
    dailyCap: max(daily, BigInt(spentInWindow) + payment).toString(),
  };
}

/** Whether these limits allow the payment as they are. */
export function allowsPayment(current: SpendingLimits | undefined, amount: string): boolean {
  if (!current) return false;
  const needed = raiseLimits(current, amount);
  return needed.perTxCap === current.perTxCap && needed.dailyCap === current.dailyCap;
}
