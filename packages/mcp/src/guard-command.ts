import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import { MldsaSigner, USDC_SAC, XLM_SAC, createGuardService } from '@veto402/sdk';
import { loadSeed } from './seed.js';

const USAGE = `Usage: veto402-mcp guard [--host 127.0.0.1] [--port 4402]

Runs the risk guard on its own, so that its key is not on the agent's machine.
Use --host 0.0.0.0 to accept requests from other machines.`;

function amountOf(asset: string, units: string): string {
  const symbol = asset === XLM_SAC ? 'XLM' : asset === USDC_SAC ? 'USDC' : null;
  return symbol ? `${Number(units) / 1e7} ${symbol}` : `${units} units of ${asset}`;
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

export function runGuard(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '4402' },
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

  const seed = loadSeed('guard-seed', process.env.VETO_GUARD_SEED);
  const signer = MldsaSigner.fromSeed(
    'ML-DSA-44',
    new Uint8Array(createHash('sha256').update(`${seed}:guard`).digest())
  );
  const service = createGuardService({
    signer,
    onDecision: ({ allowed, label, amount, asset, payTo, vault }) =>
      console.log(
        `${new Date().toISOString()} ${allowed ? 'SIGNED ' : 'REFUSED'} ${label} ${amountOf(asset, amount)} to ${payTo} from ${vault}`
      ),
  });
  service.on('error', (err) => {
    console.error(`[veto402 guard] ${err.message}`);
    process.exit(1);
  });
  service.listen(port, values.host, () => {
    const address = service.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    const [first, ...others] = reachableAddresses(values.host);
    console.log(`Veto402 guard is running. Stop it to stop every payment that needs it.

On the agent's machine, add these to the "env" of veto402-mcp:

  "VETO402_GUARD_URL": "http://${first}:${actualPort}",
  "VETO402_GUARD_KEY": "${Buffer.from(signer.getCommitment()).toString('hex')}"
${others.length > 0 ? `\nIf the agent's machine cannot reach ${first}, use one of: ${others.join(', ')}\n` : ''}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => process.exit(0));
  }
}
