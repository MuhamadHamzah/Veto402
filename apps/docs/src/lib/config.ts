/** Configuration of `veto402-mcp` for the clients that people use. */
import type { NetworkName } from './ledger';

export type Client = 'claude-code' | 'claude-desktop' | 'codex' | 'vscode' | 'other';

export const CLIENTS: { id: Client; title: string }[] = [
  { id: 'claude-code', title: 'Claude Code' },
  { id: 'claude-desktop', title: 'Claude Desktop' },
  { id: 'codex', title: 'Codex' },
  { id: 'vscode', title: 'VS Code' },
  { id: 'other', title: 'Others' },
];

export const isAccount = (address: string): boolean => /^C[A-Z2-7]{55}$/.test(address);

/** The settings of the server, without those that have their default value. */
export function settings(network: NetworkName, account: string): Record<string, string> {
  return {
    ...(network === 'mainnet' && { VETO402_NETWORK: 'mainnet' }),
    ...(account && { VETO402_ACCOUNT: account }),
  };
}

const SERVER = { command: 'npx', args: ['-y', 'veto402-mcp'] };
const COMMAND = [SERVER.command, ...SERVER.args].join(' ');

export interface Config {
  text: string;
  /** Where it goes. */
  where: string;
}

export function configFor(client: Client, env: Record<string, string>): Config {
  const pairs = Object.entries(env);
  const server = { ...SERVER, ...(pairs.length && { env }) };
  switch (client) {
    case 'claude-code': {
      const options = pairs.map(([name, value]) => ` --env ${name}=${value}`).join('');
      return {
        where: 'Run this in a terminal',
        // PowerShell swallows dashes without quotes if npm installed Claude Code.
        text: `claude mcp add${options} --transport stdio veto402 "--" ${COMMAND}`,
      };
    }
    case 'codex': {
      const table = pairs.map(([name, value]) => `${name} = "${value}"`).join('\n');
      return {
        where: '~/.codex/config.toml',
        text: `[mcp_servers.veto402]\ncommand = "npx"\nargs = ["-y", "veto402-mcp"]${table && `\n\n[mcp_servers.veto402.env]\n${table}`}`,
      };
    }
    case 'vscode':
      return {
        where: '~/.copilot/mcp-config.json',
        text: JSON.stringify({ mcpServers: { veto402: { type: 'stdio', ...server, tools: ['*'] } } }, null, 2),
      };
    case 'claude-desktop':
      return {
        where: 'claude_desktop_config.json, in Settings under Developer',
        text: JSON.stringify({ mcpServers: { veto402: server } }, null, 2),
      };
    case 'other':
      return {
        where: 'Most clients read this. Where the file is, differs',
        text: JSON.stringify({ mcpServers: { veto402: server } }, null, 2),
      };
  }
}
