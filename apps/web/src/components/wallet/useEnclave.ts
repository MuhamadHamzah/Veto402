import { useEffect, useState } from 'react';
import type { NetworkName } from '@veto402/sdk/smart-account';
import type { EnclaveState } from '@/lib/types';

/** Our guard in the enclave. Undefined until our server has asked it, null if nobody knows. */
export function useEnclave(network: NetworkName): EnclaveState | null | undefined {
  const [state, setState] = useState<EnclaveState | null>();
  useEffect(() => {
    let open = true;
    const ask = async (): Promise<EnclaveState | null> => {
      const res = await fetch(`/api/guard/enclave?network=${network}`);
      return res.ok ? res.json() : null;
    };
    ask().then(
      (found) => open && setState(found),
      () => open && setState(null)
    );
    return () => {
      open = false;
    };
  }, [network]);
  return state;
}
