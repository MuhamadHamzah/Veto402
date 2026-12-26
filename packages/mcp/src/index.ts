#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StrKey } from '@stellar/stellar-sdk';
import {
  STELLAR_IDENTIFIERS,
  TestnetError,
  USDC_SAC,
  VETO_ERROR_CODES,
  VetoGuardClient,
  VetoX402Client,
  decodeMuxedAddress,
  openAgentVault,
  readAssetLimit,
  readTestnetVault,
  type AgentVault,
  type RemoteGuard,
} from '@veto402/sdk';
import { z } from 'zod';
import { runGuard } from './guard-command.js';
import { loadSeed } from './seed.js';

function isValidVaultIdentifier(addr: string): boolean {
  return (
    typeof addr === 'string' &&
    (StrKey.isValidContract(addr) || StrKey.isValidMuxedContract(addr))
  );
}

let sharedGuard: VetoGuardClient | undefined;
let sharedX402: VetoX402Client | undefined;
let sharedVault: AgentVault | undefined;

/** The guard on another machine, or undefined when this server runs the guard itself. */
function remoteGuard(): RemoteGuard | undefined {
  const url = process.env.VETO402_GUARD_URL;
  const publicKey = process.env.VETO402_GUARD_KEY;
  if (!url && !publicKey) return undefined;
  // Paying without the guard the user asked for would be worse than not paying.
  if (!url || !publicKey) {
    throw new Error('Set both VETO402_GUARD_URL and VETO402_GUARD_KEY, or neither');
  }
  return { url, publicKey };
}

/**
 * The seed gives this machine's agent key, and the guard key unless the guard runs elsewhere. It
 * is kept on disk so that the vault address survives restarts. Whoever steals it cannot change
 * the vault's rules, because the owner key is not derived from it.
 */
function getVault(): AgentVault {
  sharedVault ??= openAgentVault({
    seed: loadSeed('testnet-vault-seed', process.env.VETO_VAULT_SEED),
    ownerPublicKey: process.env.VETO402_OWNER_KEY || undefined,
    guard: remoteGuard(),
  });
  return sharedVault;
}

const OWNER_PAGE = process.env.VETO_OWNER_URL ?? 'https://www.veto402.tech/owner';

function ownerPageUrl(params: Record<string, string> = {}): string {
  const url = new URL(OWNER_PAGE);
  url.searchParams.set('vault', getVault().contractId);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** What the vault's owner has to do before a payment that the vault refused can go through. */
function ownerAction(err: unknown, site: string): Record<string, unknown> {
  if (!(err instanceof TestnetError) || !err.payment) return {};
  const { MerchantNotAllowlisted, AssetNotAllowed, PerTxCapExceeded, DailyCapExceeded } =
    VETO_ERROR_CODES;
  const fixable = [MerchantNotAllowlisted, AssetNotAllowed, PerTxCapExceeded, DailyCapExceeded];
  if (!fixable.some((code) => code === err.contractCode)) return {};
  if (!process.env.VETO402_OWNER_KEY) {
    return {
      ownerAction: `This vault was created without an owner, so its merchants and limits are fixed. A person can create an owner key at ${OWNER_PAGE} and set it as VETO402_OWNER_KEY for this MCP server.`,
    };
  }
  return {
    ownerAction:
      'Only the owner of this vault can allow this payment. Ask them to review it on the page below, then try again.',
    ownerUrl: ownerPageUrl({
      merchant: err.payment.payTo,
      asset: err.payment.asset,
      amount: err.payment.amount,
      site: new URL(site).host,
    }),
  };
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
  version: '0.1.7',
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
      const usdc = await readAssetLimit(baseVaultAddress, USDC_SAC);
      const own = baseVaultAddress === getVault().contractId;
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
        usdcLimit: usdc ?? 'USDC payments are not allowed',
        ownerPublicKey: vault.ownerPublicKey,
        guardPublicKey: vault.guardPublicKey,
        ...(own ? { guardRunsOn: getVault().remoteGuard?.url ?? 'this machine' } : {}),
        ...(own && process.env.VETO402_OWNER_KEY ? { ownerUrl: ownerPageUrl() } : {}),
        amountsIn: 'stroops (1 XLM or 1 USDC = 10000000)',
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
      'Pay an x402 or MPP endpoint on Stellar Testnet from this server\'s Veto402 vault. VetoGuard checks the payment locally first, and the vault contract enforces its limits. The vault only pays merchants that its owner has approved: if the answer has an ownerUrl, show that link to the user instead of trying again. The first payment also funds and deploys the vault, which can take 20 seconds.',
    inputSchema: {
      url: z.string().url(),
      vaultAddress: z.string().optional(),
      intent: z.string().optional(),
      prompt: z.string().optional(),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
      body: z.string().optional().describe('JSON request body, for methods that have one'),
    },
  },
  async ({ url, vaultAddress, intent, prompt, method, body }) => {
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
        method,
        body,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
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
          reason: 'errorReason' in result ? result.errorReason : undefined,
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
        ...ownerAction(err, url),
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

async function start() {
  if (process.argv[2] === 'guard') return runGuard(process.argv.slice(3));
  return main();
}

start().catch((err) => {
  process.stderr.write(
    `[veto402-mcp] fatal startup error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`
  );
  process.exit(1);
});
