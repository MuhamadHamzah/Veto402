import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getEnvConfig } from './env.ts';

/** A real, locked Veto402 vault on Stellar Testnet (linked from the README). */
export const PUBLIC_TESTNET_VAULT = 'CB3BY3GI2UBHTZDBMJSYK3LUZHX5BU6Q4QVKTCMSDDUHUNGA6PVSBZDL';

export interface McpConnectOptions {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

export interface VetoMcpHandle {
  client: Client;
  transport: StdioClientTransport;
  listTools(): Promise<string[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult>;
  callGetPolicy(args: { vaultAddress: string }): Promise<McpToolResult>;
  callCheckRisk(args: { payload: unknown; prompt?: string }): Promise<McpToolResult>;
  callPayX402(args: { url: string; vaultAddress?: string }): Promise<McpToolResult>;
  close(): Promise<void>;
}

function splitCommandLine(cmdLine: string): { command: string; args: string[] } {
  const tokens = cmdLine.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  if (tokens.length === 0) {
    throw new Error('Empty VETO_MCP_CMD command line');
  }
  const clean = tokens.map((t) => (t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t));
  return {
    command: clean[0]!,
    args: clean.slice(1),
  };
}

export async function connectVetoMcp(opts: McpConnectOptions = {}): Promise<VetoMcpHandle> {
  const envCfg = getEnvConfig();
  const parsedDefault = splitCommandLine(envCfg.mcpCmd);
  const command = opts.command ?? parsedDefault.command;
  const args = opts.args ?? parsedDefault.args;
  const cwd = opts.cwd ?? envCfg.workspaceRoot;

  const inheritedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') {
      inheritedEnv[k] = v;
    }
  }
  if (opts.env) {
    Object.assign(inheritedEnv, opts.env);
  }

  const transport = new StdioClientTransport({
    command,
    args,
    env: inheritedEnv,
    cwd,
    stderr: 'pipe',
  });

  const client = new Client(
    {
      name: '@veto402/e2e-mcp-client',
      version: '0.1.0',
    },
    {
      capabilities: {},
    }
  );

  await client.connect(transport);

  return {
    client,
    transport,
    async listTools() {
      const res = await client.listTools();
      return res.tools.map((t) => t.name);
    },
    async callTool(name: string, toolArgs: Record<string, unknown>) {
      const res = await client.callTool({ name, arguments: toolArgs });
      return res as McpToolResult;
    },
    async callGetPolicy(toolArgs: { vaultAddress: string }) {
      const res = await client.callTool({
        name: 'veto402_get_policy',
        arguments: toolArgs,
      });
      return res as McpToolResult;
    },
    async callCheckRisk(toolArgs: { payload: unknown; prompt?: string }) {
      const res = await client.callTool({
        name: 'veto402_check_risk',
        arguments: toolArgs,
      });
      return res as McpToolResult;
    },
    async callPayX402(toolArgs: { url: string; vaultAddress?: string }) {
      const res = await client.callTool({
        name: 'veto402_pay_x402',
        arguments: toolArgs,
      });
      return res as McpToolResult;
    },
    async close() {
      try {
        await client.close();
      } finally {
        await transport.close();
      }
    },
  };
}
