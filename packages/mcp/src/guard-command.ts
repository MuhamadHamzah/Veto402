import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import {
  MldsaSigner,
  assetName,
  createGuardService,
  openEnclave,
  type GuardDecision,
} from '@veto402/sdk';
import { loadSeed } from './seed.js';
import { openShopBook } from './shops.js';

const USAGE = `Usage: veto402-mcp guard [--host 127.0.0.1] [--port 4402] [--private-shops] [--enclave]

Runs the AI guard on a machine of its own. It then buys for the agent, so whoever takes over the agent's
machine gets neither the key of the guard nor a payment for something else.
Use --host 0.0.0.0 to accept requests from other machines.
The guard talks to the shops itself, on the public internet and over HTTPS.
Use --private-shops if you also buy in your own network or without HTTPS.
Use --enclave in an Intel TDX enclave with dstack. The guard then makes a key that nobody can read,
and the chip proves which program made it. An owner trusts that program instead of a key.`;

/** An amount for people, for example `0.01 USDC`. */
export function amountOf(asset: string, units: string): string {
  const name = assetName(asset);
  return name === asset ? `${units} units of ${asset}` : `${Number(units) / 1e7} ${name}`;
}

/** A text that has words of somebody else in it, without anything that could control the terminal. */
const plain = (text: string) => text.replace(/\p{C}+/gu, ' ');

function quote(text: string): string {
  const words = plain(text);
  return JSON.stringify(words.length > 100 ? `${words.slice(0, 100)}…` : words);
}

export function describeDecision(decision: GuardDecision): string {
  const { allowed, label, amount, asset, payTo, vault, network, site, item, claimed, reason } =
    decision;
  return [
    allowed ? 'BUYS   ' : label === 'UNSURE' ? 'ASKS   ' : 'REFUSES',
    ...(label ? [label] : []),
    `${amountOf(asset, amount)} on ${network} to ${payTo} from ${vault}`,
    ...(item && site ? [`for ${quote(item)} at ${site}`] : []),
    ...(claimed ? [`which the agent called ${quote(claimed)}`] : []),
    ...(reason ? [`because: ${plain(reason)}`] : []),
  ].join(' ');
}

/**
 * Addresses at which other machines can reach a server that listens on `host`. The computer's
 * name is not used, because other machines often cannot look it up.
 */
export function reachableAddresses(host: string, interfaces = networkInterfaces()): string[] {
  if (host !== '0.0.0.0' && host !== '::') return [host];
  const found = Object.values(interfaces)
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => address.address);
  return found.length > 0 ? found : ['127.0.0.1'];
}

/** Opens the guard on its disk, with a key that survives restarts. */
function openOnDisk() {
  const seed = loadSeed('guard-seed', process.env.VETO_GUARD_SEED);
  const signer = MldsaSigner.fromSeed(
    'ML-DSA-44',
    new Uint8Array(createHash('sha256').update(`${seed}:guard`).digest())
  );
  return { signer, shops: openShopBook() };
}

export async function runGuard(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '4402' },
      'private-shops': { type: 'boolean', default: false },
      enclave: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${values.port}"`);
  }

  const logError = (err: unknown) =>
    console.error(`[veto402 guard] ${err instanceof Error ? err.message : String(err)}`);
  const enclave = values.enclave ? await openEnclave({ onError: logError }) : undefined;
  const { signer, shops } = enclave ? { ...enclave, shops: undefined } : openOnDisk();
  const service = createGuardService({
    signer,
    enclave,
    shops,
    allowPrivateShops: values['private-shops'],
    onDecision: (decision) =>
      console.log(`${new Date().toISOString()} ${describeDecision(decision)}`),
  });
  service.on('error', (err) => {
    logError(err);
    process.exit(1);
  });
  service.listen(port, values.host, () => {
    const address = service.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    const [first, ...others] = reachableAddresses(values.host);
    const url = enclave ? 'https://… (where the enclave is on the internet)' : `http://${first}:${actualPort}`;
    const key = enclave?.identity ?? Buffer.from(signer.getCommitment()).toString('hex');
    const notes = [
      shops &&
        `The guard pays a shop only for what the shop's own site offers. If the owner has not stored that site on the ledger, the guard notes the site of the first purchase here:\n${shops.file}`,
      !enclave &&
        others.length > 0 &&
        `If the agent's machine cannot reach ${first}, use one of: ${others.join(', ')}`,
    ].filter(Boolean);
    console.log(`Veto402 guard is running${enclave ? ' in an enclave' : ''}. Stop it to stop every payment that needs it.

On the agent's machine, add these to the "env" of veto402-mcp:

  "VETO402_GUARD_URL": "${url}",
  "VETO402_GUARD_KEY": "${key}"
${notes.map((note) => `\n${note}\n`).join('')}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => process.exit(0));
  }
}
