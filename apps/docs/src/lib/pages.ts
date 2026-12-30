/** Every page of the documentation, in reading order. The text of a page is in `content/<slug>.mdx`. */
export interface Page {
  slug: string;
  title: string;
  /** For the menu, if the title is too long for it. */
  short?: string;
  description: string;
}

export interface Section {
  title: string;
  /** Leaves of the section's rosette, the pattern that marks it. */
  petals: number;
  pages: Page[];
}

export const SECTIONS: Section[] = [
  {
    title: 'Get started',
    petals: 5,
    pages: [
      {
        slug: 'introduction',
        title: 'Introduction',
        description: 'What Veto402 does, what it protects you from, and which way in fits you.',
      },
      {
        slug: 'quickstart',
        title: 'Quickstart',
        description: 'From nothing to the first payment of your agent, in a few minutes and with free test money.',
      },
    ],
  },
  {
    title: 'How it works',
    petals: 6,
    pages: [
      {
        slug: 'concepts/payment-check',
        title: 'How a payment is checked',
        description: 'Every payment has to pass an AI guard and a contract. Try to get one through.',
      },
      {
        slug: 'concepts/sentence',
        title: 'The sentence',
        description: 'You write what the agent may buy. How to write it well, and what the AI makes of it.',
      },
      {
        slug: 'concepts/ai-guard',
        title: 'The AI guard',
        description: 'Two small models and an exact comparison decide what it buys, and when it asks you.',
      },
      {
        slug: 'concepts/contract-rules',
        title: 'The rules in the contract',
        description: 'What the contract checks on its own, whatever the agent and the AI say.',
      },
      {
        slug: 'concepts/post-quantum',
        title: 'Post-quantum signatures',
        description: 'Which signatures survive a quantum computer, and which do not yet.',
      },
    ],
  },
  {
    title: 'Guides',
    petals: 7,
    pages: [
      {
        slug: 'guides/wallet',
        title: 'Create a wallet with your fingerprint',
        short: 'Create a wallet',
        description: 'A wallet that only your passkey can change, and an allowance for your agent.',
      },
      {
        slug: 'guides/existing-wallet',
        title: 'Protect the wallet you have',
        description: 'Add one rule to an OpenZeppelin smart account. Its address and its code stay the same.',
      },
      {
        slug: 'guides/connect-agent',
        title: 'Connect your agent',
        description: 'One entry in the configuration of Claude, Codex, VS Code or another MCP client.',
      },
      {
        slug: 'guides/typescript',
        title: 'Pay from TypeScript',
        description: 'Give your own agent a client that pays x402 services within the rules.',
      },
      {
        slug: 'guides/separate-guard',
        title: 'Run the guard on another machine',
        short: 'Separate the guard',
        description: 'Then whoever takes over the computer of the agent still cannot buy the wrong thing.',
      },
      {
        slug: 'guides/vault',
        title: 'Use a Veto402 vault',
        description: 'Approvals by a person, budgets for several agents and a kill switch.',
      },
    ],
  },
  {
    title: 'Reference',
    petals: 8,
    pages: [
      {
        slug: 'reference/sdk',
        title: 'TypeScript SDK',
        description: 'What @veto402/sdk exports, where it runs and what it throws.',
      },
      {
        slug: 'reference/mcp',
        title: 'MCP server',
        description: 'The tools, the answers and the settings of veto402-mcp.',
      },
      {
        slug: 'reference/contracts',
        title: 'Contracts',
        description: 'Addresses on both networks, functions, and how to check that the code is ours.',
      },
      {
        slug: 'reference/errors',
        title: 'Error codes',
        description: 'What each code means and what to do about it.',
      },
    ],
  },
  {
    title: 'Trust',
    petals: 9,
    pages: [
      {
        slug: 'trust/security',
        title: 'Security and limits',
        description: 'Who can do what with which key, and what Veto402 does not protect you from.',
      },
      {
        slug: 'trust/enclave',
        title: 'A guard whose key nobody has',
        short: 'The guard in an enclave',
        description: 'It runs in an Intel enclave, and a contract checks the proof. How to follow it to the source code.',
      },
      {
        slug: 'trust/benchmarks',
        title: 'How often the AI is right',
        description: 'Scores on payments that the models never saw, with their weak spots.',
      },
      {
        slug: 'trust/proofs',
        title: 'Proofs on the ledger',
        description: 'Transactions that show what these pages claim. Your browser asks the ledger about each.',
      },
      {
        slug: 'trust/questions',
        title: 'Questions and problems',
        description: 'Short answers, and what to do when something does not work.',
      },
    ],
  },
];

export const PAGES: Page[] = SECTIONS.flatMap(({ pages }) => pages);

export const pageBySlug = (slug: string): Page | undefined => PAGES.find((page) => page.slug === slug);

export const sectionOf = (slug: string): Section | undefined =>
  SECTIONS.find(({ pages }) => pages.some((page) => page.slug === slug));

/** The pages before and after this one. */
export function neighbours(slug: string): { previous?: Page; next?: Page } {
  const at = PAGES.findIndex((page) => page.slug === slug);
  return { previous: PAGES[at - 1], next: PAGES[at + 1] };
}
