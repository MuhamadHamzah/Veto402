#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StrKey } from '@stellar/stellar-sdk';
import {
  STELLAR_IDENTIFIERS,
  VetoGuardClient,
  VetoX402Client,
  decodeMuxedAddress,
  openTestnetVault,
  readTestnetVault,
  type TestnetVault,
} from '@veto402/sdk';
import { z } from 'zod';

function isValidVaultIdentifier(addr: string): boolean {
  return (
    typeof addr === 'string' &&
    (StrKey.isValidContract(addr) || StrKey.isValidMuxedContract(addr))
  );
}

let sharedGuard: VetoGuardClient | undefined;
let sharedX402: VetoX402Client | undefined;
let sharedVault: TestnetVault | undefined;

/**
 * Seed of this machine's Testnet demo vault. Kept on disk so that spending limits and the
 * vault address survive restarts. It only ever controls free Friendbot XLM.
 */
function loadVaultSeed(): string {
  if (process.env.VETO_VAULT_SEED) return process.env.VETO_VAULT_SEED;
  const dir = process.env.VETO402_HOME ?? join(homedir(), '.veto402');
  const file = join(dir, 'testnet-vault-seed');
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved) return saved;
  } catch {
    // First run: create it below.
  }
  const seed = randomBytes(32).toString('hex');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, seed, { mode: 0o600 });
  } catch (err) {
    process.stderr.write(
      `[veto402-mcp] could not save the vault seed, so this vault lasts for one session: ${errorMessage(err)}\n`
    );
  }
  return seed;
}

function getVault(): TestnetVault {
  sharedVault ??= openTestnetVault({ seed: loadVaultSeed() });
  return sharedVault;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toolError(body: Record<string, unknown>) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(body) }],
  };
}

function getGuard(): VetoGuardClient {
  if (!sharedGuard) {
    sharedGuard = new VetoGuardClient();
  }
  return sharedGuard;
}

function getX402Client(): VetoX402Client {
  if (!sharedX402) {
    sharedX402 = new VetoX402Client({
      guard: getGuard(),
      webUrl: process.env.VETO_WEB_URL ?? 'http://127.0.0.1:3000',
      rpcUrl:
        process.env.VETO_TESTNET_RPC ??
        process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ??
        STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL,
      network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
      testnetVault: process.env.VETO_LIVE_TESTNET === '0' ? undefined : getVault(),
    });
  }
  return sharedX402;
}

const server = new McpServer({
  name: 'veto402-mcp',
  version: '0.1.4',
});

server.registerTool(
  'veto402_get_policy',
  {
    title: 'Get Veto402 Vault Policy',
    description:
      'Read the spending limits, allowlist and lockdown status of a Veto402 vault directly from the Stellar Testnet ledger. Accepts a contract address (C...) or a sub-budget address (W...). Omit vaultAddress to inspect the vault this server pays from.',
    inputSchema: {
      vaultAddress: z.string().min(1).optional(),
    },
  },
  async ({ vaultAddress: requested }) => {
    const vaultAddress = requested ?? getVault().contractId;
    if (!isValidVaultIdentifier(vaultAddress)) {
      return toolError({
        error: `Invalid Stellar vault address "${vaultAddress}": expected a valid C... contract or W... muxed contract StrKey.`,
      });
    }
    const baseVaultAddress = StrKey.isValidMuxedContract(vaultAddress)
      ? decodeMuxedAddress(vaultAddress).baseAddress
      : vaultAddress;

    // Never fall back to default limits: a wrong policy is worse than no answer.
    try {
      const vault = await readTestnetVault(baseVaultAddress);
      if (!vault) {
        return toolError({
          vaultAddress,
          error: requested
            ? `No contract exists at ${baseVaultAddress} on Stellar Testnet.`
            : `This server's vault ${baseVaultAddress} is not deployed yet. It is funded and deployed on the first veto402_pay_x402 call.`,
        });
      }
      const out: Record<string, unknown> = {
        vaultAddress,
        baseVaultAddress,
        network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
        ...vault.policy,
        lockdown: vault.quantumLockdown,
        sweepTarget: vault.sweepTarget,
        agentAddress: vault.agentAddress,
        paymentCount: vault.paymentCount,
        spentInCurrentWindow: vault.spentInWindow,
        amountsIn: 'stroops (1 XLM = 10000000)',
        source: 'stellar-testnet-ledger',
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(out) }],
        structuredContent: out,
      };
    } catch (err) {
      return toolError({
        vaultAddress,
        error: `Could not read the vault from Stellar Testnet: ${errorMessage(err)}`,
      });
    }
  }
);

server.registerTool(
  'veto402_check_risk',
  {
    title: 'Check x402 Payment Risk (VetoGuard-ONNX)',
    description:
      'Classify a payment prompt and x402/MPP challenge payload locally using sovereign VetoGuard-ONNX with zero API keys required.',
    inputSchema: {
      payload: z.union([z.string(), z.record(z.string(), z.unknown())]),
      prompt: z.string().optional(),
      intent: z.string().optional(),
    },
  },
  async ({ payload, prompt, intent }) => {
    if (payload === undefined || payload === null) {
      const errObj = {
        error: 'Missing required field "payload" (object or string).',
      };
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify(errObj) }],
      };
    }

    try {
      const res = await getGuard().checkRisk({
        intent: prompt ?? intent ?? '',
        payload,
      });
      const out: Record<string, unknown> = {
        label: res.label,
        verdict: res.verdict,
        allowed: res.allowed,
        safe: res.safe,
        blocked: !res.allowed,
        confidence: res.confidence,
        riskScore: res.riskScore,
        probabilities: res.probabilities,
        latencyMs: res.latencyMs,
        provider: res.provider,
        fallbackUsed: res.fallbackUsed,
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(out) }],
        structuredContent: out,
      };
    } catch (err) {
      const errObj = {
        error: err instanceof Error ? err.message : String(err),
      };
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify(errObj) }],
      };
    }
  }
);

server.registerTool(
  'veto402_pay_x402',
  {
    title: 'Execute Guarded x402 / MPP Payment',
    description:
      'Pay an x402 or MPP endpoint with real Stellar Testnet XLM from this server\'s Veto402 vault. VetoGuard checks the payment locally first, and the vault contract enforces its limits. The first payment also funds and deploys the vault, which can take 20 seconds.',
    inputSchema: {
      url: z.string().url(),
      vaultAddress: z.string().optional(),
      intent: z.string().optional(),
      prompt: z.string().optional(),
    },
  },
  async ({ url, vaultAddress, intent, prompt }) => {
    if (vaultAddress !== undefined && !isValidVaultIdentifier(vaultAddress)) {
      const errObj = {
        success: false,
        settled: false,
        blocked: true,
        error: `Invalid vaultAddress "${vaultAddress}": expected a valid C... contract or W... muxed contract StrKey.`,
      };
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify(errObj) }],
      };
    }

    try {
      const result = await getX402Client().pay(url, {
        intent: intent ?? prompt,
        payer: vaultAddress,
      });

      if (!result.ok) {
        const errObj = {
          success: false,
          settled: false,
          blocked: true,
          status: result.status,
          label: result.risk.label,
          settledOnChain: result.settledOnChain,
          explorerUrl: result.explorerUrl,
          error: `The merchant answered HTTP ${result.status}`,
        };
        return {
          isError: true,
          content: [{ type: 'text' as const, text: JSON.stringify(errObj) }],
        };
      }

      const out: Record<string, unknown> = {
        success: true,
        settled: result.settledOnChain,
        ...(result.settledOnChain
          ? { explorerUrl: result.explorerUrl }
          : { note: 'The merchant accepted the request, but no payment was confirmed on Stellar Testnet.' }),
        status: result.status,
        transaction: result.transaction ?? '',
        network:
          'network' in result && result.network
            ? result.network
            : STELLAR_IDENTIFIERS.TESTNET_NETWORK,
        payer:
          'payer' in result && result.payer
            ? result.payer
            : vaultAddress ?? '',
        risk: result.risk,
        data: result.data,
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(out) }],
        structuredContent: out,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const out = {
        success: false,
        settled: false,
        blocked: true,
        error: msg,
      };
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify(out) }],
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  let shuttingDown = false;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.close();
    } catch (err) {
      process.stderr.write(
        `[veto402-mcp] shutdown error: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
    process.exit(0);
  };

  transport.onclose = () => {
    void shutdown();
  };
  process.stdin.on('end', () => {
    void shutdown();
  });
  process.stdin.on('close', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });

  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(
    `[veto402-mcp] fatal startup error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`
  );
  process.exit(1);
});
