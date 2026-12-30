import { isEnclaveIdentity } from '@veto402/sdk';
import { NextResponse, type NextRequest } from 'next/server';
import { REMOTE_GUARD, isRemoteGuardUp } from '@/lib/server/demo-guard';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import type { EnclaveState } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** How agents reach our guard in the enclave, and whether it can buy on that network right now. */
export async function GET(req: NextRequest) {
  const network = req.nextUrl.searchParams.get('network') === 'mainnet' ? 'mainnet' : 'testnet';
  const isEnclave = isEnclaveIdentity(REMOTE_GUARD.publicKey);
  const isUp = isEnclave && liveTestnetEnabled() && (await isRemoteGuardUp(network));
  return NextResponse.json({ ...REMOTE_GUARD, isUp } satisfies EnclaveState);
}
