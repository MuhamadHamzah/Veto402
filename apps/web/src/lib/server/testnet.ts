import 'server-only';
import { DEMO_MERCHANT as SDK_DEMO_MERCHANT } from '@veto402/sdk';

/** Public Testnet account that receives demo payments. */
export const DEMO_MERCHANT = process.env.NEXT_PUBLIC_VETO_DEMO_MERCHANT || SDK_DEMO_MERCHANT;

/** On by default. `VETO_LIVE_TESTNET=0` keeps every flow local (offline work and unit tests). */
export function liveTestnetEnabled(): boolean {
  return process.env.VETO_LIVE_TESTNET !== '0';
}
