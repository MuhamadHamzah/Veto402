import type { AgentKeys, SmartAccountSnapshot, checkAgentAccess } from '@veto402/sdk/smart-account';

/** Public keys of the demo agent with one of the guards that it can have. */
export interface DemoKeys extends AgentKeys {
  /** The site of the shop that this guard can reach. */
  site: string;
}

/** The agent keeps the guard that its wallet knows. A new one gets the best guard, which comes first. */
export function chooseKeys(
  wallet: SmartAccountSnapshot | null | undefined,
  check: typeof checkAgentAccess,
  keys: DemoKeys[]
): DemoKeys {
  const works = ({ agentPublicKey, guardPublicKey }: DemoKeys) => {
    const { guarded, unguarded } = check(wallet!, agentPublicKey, guardPublicKey);
    return guarded.length > 0 && unguarded.length === 0;
  };
  return (wallet && keys.find(works)) ?? keys[0]!;
}
