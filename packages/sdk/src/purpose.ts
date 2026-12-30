/**
 * What an owner lets an agent buy, as the ledger keeps it: a sentence that the AI guard compares with
 * every offer, the site of each shop, and single items that the owner allowed by hand. Must stay free of
 * Node-only imports, because owners write it in browsers.
 */
import { toHex } from './ledger.js';
import { sha256 } from './payment.js';

/** Longest sentence that says what an agent may buy. */
export const MAX_PURPOSE_CHARS = 200;
/** Every payment pays for storing them again, and shops do not accept a fee that is too high. */
export const MAX_ITEMS = 10;
const MAX_ITEM_NAME_CHARS = 60;

// The AI reads English. Accents are fine, because it ignores them.
const PURPOSE_RE = /^(?=.*[a-z]{2})[\x20-\x7e\u00c0-\u024f]+$/i;
/**
 * The AI sees what a sentence is about, not what it forbids: it would sign bets for "anything except
 * gambling". So words that take something away are refused. "Weather data, nothing else" is fine.
 */
const EXCEPTIONS = [
  /\b(?:not|never|none|nor|neither|cannot|without|unless|besides|avoid\w*)\b/i,
  /\bno\b(?!-| other\b| more than\b)|\bnothing\b(?! (?:else|more|but)\b)/i,
  /\b\w+n't\b|\b(?:do|does|is|are|ca|wo|should|must)nt\b/i,
  /\bexcept(?:ing|ed|ions?)?\b|\bexcl(?:ud\w*|usions?)?\b|\b(?:any|every|all)\w* but\b/i,
  /\b(?:other|rather) than\b|\binstead of\b|\b(?:apart|aside) from\b/i,
  /\bstop (?:buying|paying|spending)\b|^(?:ban|deny|disallow|forbid|ignore|prohibit|refuse|reject)\b/i,
  /\b(?:is|are|be) (?:banned|blocked|denied|disallowed|forbidden|prohibited)\b/i,
];

/** One item of one shop that the owner allowed by hand, because the AI did not. */
export interface AllowedItem {
  /** What people read. */
  name: string;
  /** Stands for the shop and everything that it says about the item, see `itemId`. */
  id: string;
}

export interface AllowedPurchases {
  /**
   * What the agent may buy, in the owner's own words, for example "Weather data for Jakarta". The AI
   * guard reads it from the ledger and does not sign other purchases. Without it, any purchase is fine.
   */
  purpose?: string;
  /**
   * The site that each merchant sells on, by its payment address. The guard pays that address only for
   * what this site itself offers. For a merchant without one, it remembers the first site that it sees.
   */
  sites?: Record<string, string>;
  /** Purchases that the owner allowed although the AI did not. */
  items?: AllowedItem[];
}

/** The owner's sentence as the AI guard can read it. Throws if it cannot. */
export function cleanPurpose(text: string): string {
  const purpose = text
    .normalize('NFC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (purpose.length > MAX_PURPOSE_CHARS) {
    throw new Error(`Describe the purchases in at most ${MAX_PURPOSE_CHARS} characters`);
  }
  if (!PURPOSE_RE.test(purpose)) {
    throw new Error('Describe in English what the agent may buy, for example "Weather data"');
  }
  const exception = EXCEPTIONS.map((words) => words.exec(purpose)?.[0]).find(Boolean);
  if (exception) {
    throw new Error(`Describe only what the agent may buy. The AI does not understand "${exception}"`);
  }
  return purpose;
}

/** What the shop says it sells: its description and the address that is paid for. */
export function readOffer(payload: unknown): { description: string; path: string } {
  const { resource } = (payload ?? {}) as { resource?: unknown };
  const isRecord = typeof resource === 'object' && resource !== null && !Array.isArray(resource);
  const { url, description } = (isRecord ? resource : { url: resource }) as {
    url?: unknown;
    description?: unknown;
  };
  let path = '';
  if (typeof url === 'string' && url) {
    try {
      const { pathname, search } = new URL(url, 'https://shop.invalid');
      path = decodeURIComponent(pathname + search);
    } catch {
      path = url;
    }
  }
  return { description: typeof description === 'string' ? description : '', path };
}

/**
 * Stands for one item: the site that sells it, its address there and its description. A shop that
 * changes any of them sells another item.
 */
export function itemId(site: string, offer: { description: string; path: string }): string {
  return toHex(sha256(JSON.stringify([site, offer.path, offer.description]))).slice(0, 16);
}

/** Cuts a long text after a word, so that people still recognize it. */
function shorten(text: string, max: number): string {
  const letters = [...text];
  if (letters.length <= max) return text;
  const start = letters.slice(0, max - 1).join('');
  const lastWord = start.lastIndexOf(' ');
  return `${start.slice(0, lastWord > max / 2 ? lastWord : undefined).replace(/[\s(,;:-]+$/, '')}…`;
}

/** An item in the form that the owner's limits take. */
export function allowedItem(site: string, offer: { description: string; path: string }): AllowedItem {
  const name = (offer.description || offer.path || site).replace(/[\p{C}\s]+/gu, ' ').trim();
  return { name: shorten(name, MAX_ITEM_NAME_CHARS) || site, id: itemId(site, offer) };
}

const SITES = 'Shops: ';
const UNKNOWN_SITE = '?';
const SITE_RE = /^[^\s,?]+$/;
const ITEM_RE = /^Also: (.+) #([0-9a-f]{16})$/;

type Merchants = string[] | 'any';

/** The text that the ledger stores. The sites are in the order of the merchants. */
export function writePurchases(
  { purpose, sites = {}, items = [] }: AllowedPurchases,
  merchants: Merchants
): string | undefined {
  // Without a sentence any purchase is fine, so there is nothing that the guard could compare.
  if (purpose === undefined) return undefined;
  if (items.length > MAX_ITEMS) {
    throw new Error(`Only ${MAX_ITEMS} single items can be allowed. Remove one, or change the sentence`);
  }
  const names = merchants === 'any' ? [] : merchants.map((merchant) => sites[merchant]);
  const wrong = names.find((site) => site !== undefined && !SITE_RE.test(site));
  if (wrong !== undefined) throw new Error(`"${wrong}" is not the name of a site`);
  return [
    cleanPurpose(purpose),
    ...(names.some(Boolean) ? [SITES + names.map((site) => site ?? UNKNOWN_SITE).join(', ')] : []),
    ...items.map(({ name, id }) => `Also: ${name} #${id}`),
  ].join('\n');
}

/** What `writePurchases` stored. If somebody else wrote the text, all of it counts as the sentence. */
export function readPurchases(text: string, merchants: Merchants): AllowedPurchases {
  const [purpose, ...lines] = text.split('\n');
  const sites: Record<string, string> = {};
  const items: AllowedItem[] = [];
  for (const line of lines) {
    const [, name, id] = ITEM_RE.exec(line) ?? [];
    const names = line.startsWith(SITES) ? line.slice(SITES.length).split(', ') : [];
    if (name && id) items.push({ name, id });
    else if (merchants !== 'any' && names.length === merchants.length) {
      merchants.forEach((merchant, i) => {
        if (names[i] !== UNKNOWN_SITE) sites[merchant] = names[i]!;
      });
    } else return { purpose: text };
  }
  return {
    purpose,
    ...(Object.keys(sites).length > 0 && { sites }),
    ...(items.length > 0 && { items }),
  };
}

/** The sentence that this offer has to fit. None if the owner allowed any purchase, or this very item. */
export function purposeOf(
  allowed: AllowedPurchases | undefined,
  site: string,
  payload: unknown
): string | undefined {
  const id = itemId(site, readOffer(payload));
  return allowed?.items?.some((item) => item.id === id) ? undefined : allowed?.purpose;
}
