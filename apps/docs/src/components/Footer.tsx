import { APP, GITHUB } from '@/lib/links';

const LINKS = [
  ['Website', APP],
  ['Create a wallet', `${APP}/wallet`],
  ['Trick our AI', `${APP}/attack`],
  ['GitHub', GITHUB],
  ['SDK on npm', 'https://www.npmjs.com/package/@veto402/sdk'],
  ['MCP server on npm', 'https://www.npmjs.com/package/veto402-mcp'],
] as const;

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1328px] flex-col gap-8 px-5 py-12 sm:px-6 md:flex-row md:items-start md:justify-between">
        <p className="max-w-[460px] text-[15px] leading-relaxed text-muted">
          We audited the contracts ourselves, but nobody outside has yet. On Mainnet, keep only small amounts in a
          wallet that an agent uses.
        </p>
        <ul className="grid grid-cols-2 gap-x-10 gap-y-2.5 text-[15px] sm:grid-cols-3">
          {LINKS.map(([title, href]) => (
            <li key={href}>
              <a href={href} className="text-muted transition-colors hover:text-white">
                {title}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
