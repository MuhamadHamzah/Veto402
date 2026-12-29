/**
 * Turns a page with components into plain Markdown. A component that shows text keeps it, a list from
 * our data is written out, and what only works on the website says so.
 */
import { ERROR_GROUPS } from './errors';
import {
  MAINNET_PROOFS,
  NETWORKS,
  TESTNET_PROOFS,
  contractUrl,
  txUrl,
  type ContractName,
  type NetworkName,
} from './ledger';
import { SITE } from './links';

const INTERACTIVE: Record<string, string> = {
  PaymentCheck: 'try a payment against every check',
  SentenceLab: 'write a sentence and see which offers the guard signs',
};

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const networkOf = (tag: string) => (attribute(tag, 'network') ?? 'testnet') as NetworkName;

const proofs = (network: NetworkName) =>
  (network === 'mainnet' ? MAINNET_PROOFS : TESTNET_PROOFS)
    .map(({ hash, shows, refused }) => `- ${shows} [${refused ? 'Refused' : 'Settled'}](${txUrl(hash, network)})`)
    .join('\n');

const errors = () =>
  ERROR_GROUPS.map(({ title, about, codes }) => {
    const rows = codes.map(({ code, name, means, fix }) => `| ${code} | ${name} | ${means}${fix ? ` ${fix}` : ''} |`);
    return `## ${title}\n\n${about}\n\n| Code | Name | What it means |\n|---|---|---|\n${rows.join('\n')}`;
  }).join('\n\n');

/** What the configuration builder makes for a wallet, in the form that most clients read. */
const CONFIG = `\`\`\`json
{
  "mcpServers": {
    "veto402": {
      "command": "npx",
      "args": ["-y", "veto402-mcp"],
      "env": { "VETO402_ACCOUNT": "C..." }
    }
  }
}
\`\`\`

For real money, also set \`"VETO402_NETWORK": "mainnet"\`.`;

export function toMarkdown(mdx: string): string {
  const pieces = mdx.replace(/\r\n/g, '\n').split(/(^```[\s\S]*?^```$)/m);
  return pieces
    .map((piece) => (piece.startsWith('```') ? piece.replace(/^(```\w*).*$/m, '$1') : withoutTags(piece)))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function withoutTags(text: string): string {
  let step = 0;
  return text
    .replace(/^(?:import|export) .*$/gm, '')
    .replace(/<Tx\b([^>]*)>([\s\S]*?)<\/Tx>/g, (_, tag: string, label: string) => {
      return `[${label.trim()}](${txUrl(attribute(tag, 'hash')!, networkOf(tag))})`;
    })
    .replace(/<Contract\b([^>]*)\/>/g, (_, tag: string) => {
      const network = networkOf(tag);
      const id = NETWORKS[network].contracts[attribute(tag, 'name') as ContractName]!;
      return `[\`${id}\`](${contractUrl(id, network)})`;
    })
    .replace(/<Steps>/g, () => {
      step = 0;
      return '';
    })
    .replace(/<Step\b([^>]*)>/g, (_, tag: string) => `**${(step += 1)}. ${attribute(tag, 'title')}**\n`)
    .replace(/<Tab\b([^>]*)>/g, (_, tag: string) => `**${attribute(tag, 'label')}**\n`)
    .replace(/<Note\b([^>]*)>/g, (_, tag: string) => {
      const title = attribute(tag, 'title');
      return title ? `**${title}**\n` : '';
    })
    .replace(/<([A-Z]\w*)\b([^>]*)\/>/g, (_, name: string, tag: string) => {
      if (name === 'Proofs') return proofs(networkOf(tag));
      if (name === 'Errors') return errors();
      if (name === 'ConfigBuilder') return CONFIG;
      return INTERACTIVE[name] ? `*On ${SITE} you can ${INTERACTIVE[name]}.*` : '';
    })
    .replace(/<\/?[A-Z]\w*\b[^>]*>/g, '')
    .replace(/\]\(\/(?!\/)([^)#]*)(#[^)]*)?\)/g, (_, path: string, hash = '') => `](${SITE}/${path}${hash})`);
}
