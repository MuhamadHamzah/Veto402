/** A payment that was refused. The agent passes it on in the address of the owner's page. */
export interface PaymentRequest {
  merchant: string;
  asset: string;
  amount: string;
  site: string;
  /** What the shop says it sells, and at which address of its site. */
  item?: string;
  path?: string;
  /** Stands for exactly this item, see `itemId` in the SDK. Missing if the link would be too long. */
  id?: string;
  /** What the owner allowed when the AI guard did not sign for this item. */
  purpose?: string;
  /** The AI guard could not tell whether the item fits. */
  unsure?: boolean;
}

/** An agent sends at most as much, see `itemParams` in packages/mcp. */
const MAX_TEXT = 600;

export function readPaymentRequest(params: URLSearchParams): PaymentRequest | null {
  const merchant = params.get('merchant');
  const asset = params.get('asset');
  const amount = params.get('amount');
  if (!merchant || !asset || !amount || !/^\d{1,18}$/.test(amount)) return null;
  const text = (name: string) => params.get(name)?.slice(0, MAX_TEXT) || undefined;
  return {
    merchant,
    asset,
    amount,
    site: text('site') ?? '',
    item: text('item'),
    path: text('path'),
    id: text('id'),
    purpose: text('purpose'),
    unsure: params.get('unsure') === '1' || undefined,
  };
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
