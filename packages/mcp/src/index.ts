#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StrKey } from '@stellar/stellar-sdk';
import {
  STELLAR_IDENTIFIERS,
  VetoGuardClient,
  VetoPolicyClient,
  VetoX402Client,
  decodeMuxedAddress,
} from '@veto402/sdk';
import { z } from 'zod';

function resolveArtifactsDir(): string {
  const envDir = process.env.VETO_ML_ARTIFACTS_DIR;
  if (envDir && existsSync(join(envDir, 'vetoguard_int8.onnx'))) {
    return envDir;
  }
  const cwdDir = resolve(process.cwd(), 'ml/artifacts');
  if (existsSync(join(cwdDir, 'vetoguard_int8.onnx'))) {
    return cwdDir;
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, '../../../ml/artifacts'),
    resolve(moduleDir, '../../ml/artifacts'),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'vetoguard_int8.onnx'))) {
      return candidate;
    }
  }
  return cwdDir;
}

function isValidVaultIdentifier(addr: string): boolean {
  return (
    typeof addr === 'string' &&
    (StrKey.isValidContract(addr) || StrKey.isValidMuxedContract(addr))
  );
}

let sharedGuard: VetoGuardClient | undefined;
let sharedX402: VetoX402Client | undefined;
let sharedPolicy: VetoPolicyClient | undefined;

function getGuard(): VetoGuardClient {
  if (!sharedGuard) {
    sharedGuard = new VetoGuardClient({
      artifactsDir: resolveArtifactsDir(),
    });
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
    });
  }
  return sharedX402;
}

function getPolicyClient(): VetoPolicyClient {
  if (!sharedPolicy) {
    sharedPolicy = new VetoPolicyClient({
      rpcUrl:
        process.env.VETO_TESTNET_RPC ??
        process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ??
        STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL,
      network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    });
  }
  return sharedPolicy;
}

const server = new McpServer({
  name: 'veto402-mcp',
  version: '0.1.0',
});

server.registerTool(
  'veto402_get_policy',
  {
    title: 'Get Veto402 Vault Policy',
    description:
      'Retrieve Tier 0/1/2 firewall policy metadata for a Veto402 vault contract (C...) or CAP-84 muxed sub-budget address (W...).',
    inputSchema: {
      vaultAddress: z.string().min(1),
    },
  },
  async ({ vaultAddress }) => {
    if (!isValidVaultIdentifier(vaultAddress)) {
      const errObj = {
        error: `Invalid Stellar vault address "${vaultAddress}": expected a valid C... contract or W... muxed contract StrKey.`,
      };
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify(errObj) }],
      };
    }

    const baseVaultAddress = StrKey.isValidMuxedContract(vaultAddress)
      ? decodeMuxedAddress(vaultAddress).baseAddress
      : vaultAddress;

    const webUrl = (
      process.env.VETO_WEB_URL ?? 'http://127.0.0.1:3000'
    ).replace(/\/+$/, '');
    try {
      const res = await fetch(
        `${webUrl}/api/vault/state?vaultId=${encodeURIComponent(baseVaultAddress)}`,
        { signal: AbortSignal.timeout(1200) }
      );
      if (res.ok) {
        const remote = (await res.json()) as Record<string, unknown>;
        const out: Record<string, unknown> = {
          vaultAddress,
          baseVaultAddress,
          perTxCap: remote.perTxCap ?? remote.per_tx_cap ?? '10000000',
          dailyCap: remote.dailyCap ?? remote.daily_cap ?? '100000000',
          allowlist: remote.allowlist ?? [STELLAR_IDENTIFIERS.TESTNET_USDC_SAC],
          lockdown: Boolean(
            remote.quantumLockdown ?? remote.quantum_lockdown ?? remote.lockdown ?? false
          ),
          cooldownLedgers: remote.minLedgerCooldown ?? remote.cooldownLedgers ?? 5,
          requireRiskCosig: Boolean(remote.requireRiskCosig ?? true),
          source: 'control-plane',
          ...remote,
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(out) }],
          structuredContent: out,
        };
      }
    } catch {
      // Offline/synthetic vault fallback below
    }

    const policyClient = getPolicyClient();
    const inv = policyClient.buildGetPolicyInvocation({
      vaultId: baseVaultAddress,
    });
    const fallbackOut: Record<string, unknown> = {
      vaultAddress,
      baseVaultAddress,
      network: policyClient.network,
      rpcUrl: policyClient.rpcUrl,
      perTxCap: '10000000',
      dailyCap: '100000000',
      allowlist: [STELLAR_IDENTIFIERS.TESTNET_USDC_SAC],
      lockdown: false,
      cooldownLedgers: 5,
      cooldownSeconds: 25,
      requireRiskCosig: true,
      invocationFn: inv.fnName,
      source: 'offline-default',
    };
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(fallbackOut) }],
      structuredContent: fallbackOut,
    };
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
      'Fetch HTTP 402 payment challenge, evaluate risk locally via VetoGuard-ONNX before signing, and settle approved x402 or MPP endpoints.',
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
          error: `Settlement failed with HTTP ${result.status}`,
        };
        return {
          isError: true,
          content: [{ type: 'text' as const, text: JSON.stringify(errObj) }],
        };
      }

      const out: Record<string, unknown> = {
        success: true,
        settled: true,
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
