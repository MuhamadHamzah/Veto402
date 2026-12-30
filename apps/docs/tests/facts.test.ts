/** The documentation must say what the code says. */
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { NETWORKS as SDK_NETWORKS } from '@veto402/sdk/smart-account';
import { TESTNET_FACTORY_ID } from '@veto402/sdk';
import { describe, expect, it } from 'vitest';
import { CHECKS, NAMES, follow, type Payment } from '@/lib/check';
import { configFor, isAccount, settings } from '@/lib/config';
import { ERROR_GROUPS } from '@/lib/errors';
import { MAINNET_PROOFS, NETWORKS, TESTNET_PROOFS } from '@/lib/ledger';
import { mcpConfig } from '../../web/src/lib/mcp-config';

const ROOT = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

describe('what is on the ledger', () => {
  it('has the contracts that the SDK uses', () => {
    for (const network of ['mainnet', 'testnet'] as const) {
      const { policyId, guardVerifierId, enclaveVerifierId } = SDK_NETWORKS[network];
      expect(NETWORKS[network].contracts).toMatchObject({
        policy: policyId,
        verifier: guardVerifierId,
        enclaveVerifier: enclaveVerifierId,
      });
    }
    expect(NETWORKS.testnet.contracts.factory).toBe(TESTNET_FACTORY_ID);
  });

  it('shows the transactions of the launch', () => {
    const { transactions } = JSON.parse(read('docs/mainnet.json'));
    const { offPurpose, sentence, purchase, theft } = transactions;
    const { enclaveProof, enclaveRule, enclavePurchase, enclaveTheft } = transactions;
    expect(MAINNET_PROOFS.map(({ hash }) => hash)).toEqual([
      ...[offPurpose, sentence, purchase, theft],
      ...[enclaveProof, enclaveRule, enclavePurchase, enclaveTheft],
    ]);
  });

  it('names every transaction once', () => {
    const hashes = [...MAINNET_PROOFS, ...TESTNET_PROOFS].map(({ hash }) => hash);
    expect(new Set(hashes).size).toBe(hashes.length);
    for (const hash of hashes) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('error codes', () => {
  const sources = ['veto-types/src/errors.rs', 'veto-enclave-verifier/src/lib.rs'];
  const inContracts = new Map(
    sources
      .flatMap((file) => [...read(`contracts/${file}`).matchAll(/^\s*(\w+) = (\d{4}),/gm)])
      .map(([, name, code]) => [Number(code), name!] as const)
  );
  const listed = ERROR_GROUPS.flatMap(({ codes }) => codes);

  it('are those of the contracts, each once', () => {
    expect(new Map(listed.map(({ code, name }) => [code, name]))).toEqual(inContracts);
    expect(listed).toHaveLength(inContracts.size);
  });

  it('have the same names in the payment check', () => {
    for (const [code, name] of Object.entries(NAMES)) expect(inContracts.get(Number(code))).toBe(name);
  });
});

describe('payment check', () => {
  const good: Payment = { offer: 'fits', guard: 'works', shop: 'approved', amount: 0.01, spent: 0 };
  /** The question that ends the payment, or nothing if it settles. */
  const refusedBy = (change: Partial<Payment>) => {
    const at = follow({ ...good, ...change }).indexOf('refused');
    return at < 0 ? undefined : (CHECKS[at]!.code ?? CHECKS[at]!.question);
  };

  it('asks in the order of the contract', () => {
    const source = read('contracts/veto-policy/src/lib.rs');
    const body = source.slice(source.indexOf('fn check_payment'));
    const codes = CHECKS.flatMap(({ code }) => (code ? NAMES[code] : []));
    const places = codes.map((name) => body.indexOf(`VetoError::${name}`));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it('refuses for the right reason', () => {
    expect(refusedBy({})).toBeUndefined();
    expect(refusedBy({ offer: 'attack' })).toBe('Is the offer free of orders to the agent?');
    expect(refusedBy({ offer: 'other' })).toBe('Does it fit your sentence?');
    expect(refusedBy({ guard: 'skipped' })).toBe(4109);
    expect(refusedBy({ offer: 'attack', guard: 'fooled', shop: 'stranger' })).toBe(4105);
    expect(refusedBy({ amount: 1.01 })).toBe(4106);
    expect(refusedBy({ amount: 1, spent: 4.01 })).toBe(4107);
    expect(refusedBy({ amount: 1, spent: 4 })).toBeUndefined();
  });

  it('asks nothing more after a refusal', () => {
    expect(follow({ ...good, offer: 'other' }).slice(2)).toEqual(Array(5).fill('unreached'));
  });
});

describe('configuration', () => {
  const wallet = NETWORKS.mainnet.contracts.policy!;
  const env = settings('mainnet', wallet);

  it('is the one of the wallet page', () => {
    expect(isAccount(wallet)).toBe(true);
    for (const client of ['other', 'claude-desktop'] as const) {
      expect(JSON.parse(configFor(client, env).text)).toEqual(JSON.parse(mcpConfig(env)));
    }
  });

  it('is one command, which every terminal understands', () => {
    expect(configFor('claude-code', env).text).toBe(
      `claude mcp add --env VETO402_NETWORK=mainnet --env VETO402_ACCOUNT=${wallet} --transport stdio veto402 "--" npx -y veto402-mcp`
    );
    expect(configFor('claude-code', {}).text).toBe('claude mcp add --transport stdio veto402 "--" npx -y veto402-mcp');
  });

  it('leaves out what is the default', () => {
    expect(settings('testnet', '')).toEqual({});
    expect(JSON.parse(configFor('other', {}).text).mcpServers.veto402).not.toHaveProperty('env');
  });
});

describe('the models', () => {
  it('have the sizes that the pages name', () => {
    const page = read('apps/docs/content/concepts/ai-guard.mdx');
    const sizes = ['vetoguard_int8.onnx', 'purpose_int8.onnx'].map(
      (file) => `${(statSync(resolve(ROOT, 'ml/artifacts', file)).size / 2 ** 20).toFixed(1)} MB`
    );
    for (const size of sizes) expect(page).toContain(`A model of ${size}`);
    expect(read('apps/docs/content/trust/benchmarks.mdx')).toContain(`| ${sizes.join(' | ')} |`);
  });

  it('have the scores of the evaluation', () => {
    const measured = ['README.md', 'ml/purpose/README.md', 'ml/redteam/README.md'].map(read).join('\n');
    const claimed = read('apps/docs/content/trust/benchmarks.mdx').match(/\d+(?:\.\d+)?%|(?<=\()\d[\d,]* of [\d,]+/g)!;
    expect(claimed.length).toBeGreaterThan(10);
    expect(claimed.filter((score) => !measured.includes(score))).toEqual([]);
  });
});
