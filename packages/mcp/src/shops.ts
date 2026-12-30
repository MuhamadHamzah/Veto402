import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ShopBook } from '@veto402/sdk';
import { homeFolder } from './seed.js';

/** Remembers in `guard-shops.json` which sites sell for which payment address, if the ledger does not say it. */
export function openShopBook(): ShopBook & { file: string } {
  const file = join(homeFolder(), 'guard-shops.json');
  let saved = '{}';
  try {
    saved = readFileSync(file, 'utf8');
  } catch {
    // The guard has not bought anything yet.
  }
  let shops: Map<string, readonly string[]>;
  try {
    shops = new Map(Object.entries(JSON.parse(saved) as Record<string, string[]>));
  } catch {
    throw new Error(`${file} is not valid JSON. Correct it, or delete it to learn all shops again`);
  }
  return {
    file,
    get: (payTo) => shops.get(payTo),
    set(payTo, sites) {
      shops.set(payTo, sites);
      mkdirSync(homeFolder(), { recursive: true });
      writeFileSync(file, `${JSON.stringify(Object.fromEntries(shops), null, 2)}\n`);
    },
  };
}
