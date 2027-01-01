#!/usr/bin/env node
// Follows a guard in an Intel enclave back to this source code, without believing the guard, whoever
// runs its machine, or us. Every step rests on the one before it:
//
//   Intel’s root key -> the machine -> its system and settings -> the image -> the source code
//
//   node scripts/check-enclave-guard.mjs              the guard of Veto402, from its saved proof
//   node scripts/check-enclave-guard.mjs https://...  a running guard
//
// Add --testnet to ask the contract on Testnet about a running guard. Needs `pnpm build`, but no account
// and no money, because the contract is only simulated.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { askIntel } from './lib/intel.mjs';
import { root, sdk } from './lib/testnet.mjs';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { testnet: { type: 'boolean', default: false } },
});
const [runningAt] = positionals;
const REPO = 'MuhamadHamzah/Veto402';
const read = (path) => readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n').trim();
const date = (seconds) => new Date(seconds * 1000).toUTCString();

function must(holds, otherwise) {
  if (holds) return;
  console.error(`  ✗  ${otherwise}\n`);
  process.exit(1);
}
const shown = (fact, ...details) => console.log([`  ✓  ${fact}`, ...details].join('\n     '));
const open = (question) => console.log(`  -  ${question}`);

const guard = runningAt
  ? { url: runningAt, network: args.testnet ? 'testnet' : 'mainnet', ...(await sdk.readEnclaveGuard(runningAt)) }
  : JSON.parse(read('apps/web/public/enclave-guard.json'));
const { url, network } = guard;
const { title, enclaveVerifierId } = sdk.NETWORKS[network];
console.log(`\nThe guard at ${url}${runningAt ? '' : ', from its saved proof'}\n`);

const { proof } = guard;
const identity = await sdk.checkGuardProof(proof, network).catch((err) => must(false, err.message));
must(identity === guard.identity, `The guard says that it is ${guard.identity}, but it is ${identity}`);
shown(
  'The proof is signed by an Intel chip, and Intel’s root key vouches for that chip',
  `Checked by the contract ${enclaveVerifierId} on ${title}`,
  `Identity of the guard: ${identity}`,
  `The key it signs with: ${proof.key}, until ${date(proof.validUntil)}`
);

const intel = await askIntel(proof.quote).catch((err) => ({ status: err.message }));
must(!intel.isWithdrawn, 'Intel has withdrawn this chip');
if (intel.status === 'UpToDate') {
  shown('Intel has not withdrawn the chip, and the software of the machine is up to date', 'The contract cannot ask that');
} else open(`Intel’s list of today does not say that this machine is up to date: ${intel.status}`);

const { system, compose, doubts } = sdk.inspectGuard(guard);
must(!doubts.length, `The machine has ${doubts.join(', and ')}`);
must(
  compose.replaceAll('\r\n', '\n').trim() === read('deploy/enclave/docker-compose.yml'),
  `It runs something else than deploy/enclave/docker-compose.yml:\n\n${compose}`
);
const [, image, digest] = compose.match(/image: (\S+@(sha256:[0-9a-f]{64}))/) ?? [];
must(digest, 'deploy/enclave/docker-compose.yml does not name one image');
shown(
  `The machine runs ${system}, as it was published, and in it only this image`,
  image,
  'It started with deploy/enclave/docker-compose.yml. deploy/enclave/README.md says how to check the system'
);

const res = await fetch(`https://api.github.com/repos/${REPO}/attestations/${digest}`);
const [signed] = res.ok ? (await res.json()).attestations : [];
must(signed, `GitHub does not say that it built this image from ${REPO} (${res.status})`);
const [id] = new URL(signed.bundle_url).pathname.split('/').at(-1).split('.');
// GitHub keeps old statements elsewhere. Then only its page shows the commit.
const statement = signed.bundle && JSON.parse(atob(signed.bundle.dsseEnvelope.payload));
const [source] = statement?.predicate.buildDefinition.resolvedDependencies ?? [];
shown(
  `GitHub signed that it built that image from ${source ? `commit ${source.digest.gitCommit}` : 'this repository'}`,
  `https://github.com/${REPO}/attestations/${id}`,
  `Check the signature:   gh attestation verify oci://${image} --repo ${REPO}`,
  'Or build it yourself:  bash deploy/enclave/build.sh, which has to print the same digest'
);

const isOn = await fetch(url, { signal: AbortSignal.timeout(10_000) }).then((res) => res.ok, () => false);
const until = await sdk.readProvenUntil(identity, proof.key, network);
if (until > Date.now() / 1000) shown(`${title} accepts payments that this key signs, until ${date(until)}`);
else if (isOn) open(`${title} accepts no payments that this key signs, because the proof is not recorded there now`);
else shown('Nobody can sign with this key any more, because it was only in the memory of the machine');

console.log(
  isOn
    ? `
Settings for an agent that shall use this guard:

  VETO402_GUARD_URL=${url}
  VETO402_GUARD_KEY=${identity}
`
    : `
The machine is off. It was a test with real money until about 2 January 2027, and the proof above does not
need it. To run a guard of your own, see deploy/enclave/README.md.
`
);
