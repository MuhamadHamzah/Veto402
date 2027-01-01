import { useEffect, useState } from 'react';
import type { ArenaStatus } from '@/lib/types';

/** The wallet that everybody attacks, and how often. Undefined until the server answers, or if it does not. */
export function useArenaStatus() {
  const [status, setStatus] = useState<ArenaStatus>();

  useEffect(() => {
    let open = true;
    fetch('/api/attack/stats')
      .then((res) => (res.ok ? res.json() : undefined))
      .then((found) => open && setStatus(found))
      .catch(() => {});
    return () => {
      open = false;
    };
  }, []);

  return status;
}
