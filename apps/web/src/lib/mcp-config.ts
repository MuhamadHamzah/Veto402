/** Configuration that a visitor pastes into Claude, Cursor or another MCP client. */
export function mcpConfig(env: Record<string, string>): string {
  const variables = Object.entries(env).map(([name, value]) => `        "${name}": "${value}"`);
  return `{
  "mcpServers": {
    "veto402": {
      "command": "npx",
      "args": ["-y", "veto402-mcp"],
      "env": {
${variables.join(',\n')}
      }
    }
  }
}`;
}
