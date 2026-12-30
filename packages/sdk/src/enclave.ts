/**
 * A guard in an Intel TDX enclave, a machine that not even its operator can look into. The guard makes
 * its key there, and the chip proves which program made it. The contract `veto-enclave-verifier` checks
 * that proof on the ledger, up to Intel's root key. So an owner trusts a program instead of whoever
 * holds a key. Must stay free of Node-only imports, because owners check a guard in the browser.
 */
import { Operation, xdr, type Keypair } from '@stellar/stellar-sdk';
import {
  LedgerError,
  dataKey,
  fromHex,
  readContract,
  readValues,
  server,
  simulateAndSign,
  submitAndConfirm,
  toHex,
  u64,
  type SubmittedTx,
} from './ledger.js';
import { NETWORKS, type NetworkName } from './network.js';
import { isEnclaveIdentity, sha256, type PayingAccount } from './payment.js';

const KEY_CONTEXT = 'veto402:enclave-key:v1';
const REQUEST_TIMEOUT_MS = 30_000;
/** A payment has to reach the ledger while the proof still counts. */
const MIN_SECONDS_LEFT = 600;

/** Shows which program holds a key. Everything but the date is hex. */
export interface GuardProof {
  /** SHA-256 of the guard's ML-DSA-44 public key. */
  key: string;
  /** Until when the guard may sign with it, in seconds since 1970. */
  validUntil: number;
  /** What the chip signed. */
  quote: string;
  /** What the machine recorded about the program when it started. */
  log: string[];
}

/** What a guard in an enclave says about itself. Only the contract can tell whether it is true. */
export interface EnclaveGuard {
  /** Stands for the program, its machine and nothing else. Rules name it instead of a key. */
  identity: string;
  proof: GuardProof;
  /** The settings that the program was started with, see `readSettings`. */
  program: string;
}

/** What a machine runs, as far as its proof shows it. */
export interface GuardProgram {
  /** The system of the machine, if it is one that we know. */
  system?: string;
  /** The text of its docker-compose.yml. */
  compose: string;
  /** What else could change the program or read its key. Empty if we know everything on the machine. */
  doubts: string[];
}

/** Where a proof has what the chip measured before the system started, in bytes. */
const MEASURED = [
  [168, 184],
  [184, 232],
  [376, 424],
  [424, 472],
  [472, 520],
] as const;

/** Systems that we know. `deploy/enclave/README.md` says how to compute the values. */
const SYSTEMS = [
  {
    name: 'dstack 0.6.7',
    measured: [
      // What the machine may do. For example, nobody can debug it.
      '00000010000000000702000000000000',
      // The firmware
      '2a674327c50218dba880066b349b8d559d749ed68dce33fd651c184a877d084b07a9e583767a7ad5da13ed91deec2b70',
      // 1 vCPU, 2 GB and no other devices than usual
      '68102e7b524af310f7b7d426ce75481e36c40f5d513a9009c046e9d37e31551f0134d954b496a3357fd61d03f07ffe96',
      // The kernel
      '21d36d7a206505748362d8d6621add7d1ffd286f9f0621a9186f78f4cf83d7534453349f8ba88e4855e43c083628c33a',
      // How the kernel starts, with the hash of all files of the system
      'd234c5ee806a40c0290470f72eba805ef56d002a03b671b663370d9567a4fde7e0e9b16860a12bf4c5bbafa75f5a85a6',
    ],
  },
];

/**
 * The scripts that Phala Cloud runs on its machines before a program, by their SHA-256. It publishes them
 * at https://cloud.phala.com/reference-values. They download the image and prepare the network.
 */
const PLATFORM_SCRIPTS = [
  '31bdb7e71f97cdfdbb9360976dfc7bc30edfb4cce58cbfe43e9481db6a5dd605',
  'd104dcf547ee3829d7132af363b7f7599063d5af8ed7c4b35abfeb71030512ad',
];

/** Settings of dstack that start nothing and let nobody into the machine. */
const HARMLESS_SETTINGS = new Set([
  'features',
  'gateway_enabled',
  'key_provider',
  'key_provider_id',
  'kms_enabled',
  'local_key_provider_enabled',
  'manifest_version',
  'name',
  'no_instance_id',
  'port_policy',
  'public_logs',
  'public_sysinfo',
  'public_tcbinfo',
  'secure_time',
  'storage_fs',
  'tproxy_enabled',
]);

const utf8 = (text: string) => new TextEncoder().encode(text);

/** What the chip has to sign (64 bytes, hex), so that a proof is about this key and this date. */
export function reportData(key: Uint8Array, validUntil: number): string {
  const date = new Uint8Array(8);
  new DataView(date.buffer).setBigUint64(0, BigInt(validUntil));
  const statement = Uint8Array.from([...utf8(KEY_CONTEXT), ...key, ...date]);
  return toHex(sha256(statement)).padEnd(128, '0');
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(fromHex(hex));
const evidence = ({ quote, log }: GuardProof) => [bytes(quote), xdr.ScVal.scvVec(log.map(bytes))];

/**
 * Lets the contract check a proof without sending anything to the ledger. Returns the identity of the
 * guard. Throws if the proof is wrong, or about another key.
 */
export async function checkGuardProof(
  proof: GuardProof,
  network: NetworkName = 'testnet'
): Promise<string> {
  const { enclaveVerifierId } = NETWORKS[network];
  const proven = (await readContract(server(network), enclaveVerifierId, 'check', evidence(proof))) as {
    identity: Uint8Array;
    report_data: Uint8Array;
  };
  if (toHex(proven.report_data) !== reportData(fromHex(proof.key), proof.validUntil)) {
    throw new LedgerError('This proof is about another key or another date');
  }
  return toHex(proven.identity);
}

/** The first event of this name in the log of a proof, in hex. dstack writes them in two formats. */
function readEvent({ log }: GuardProof, name: string): string | undefined {
  const start = `01000008${toHex(utf8(`:${name}:`))}`;
  for (const line of log) {
    if (line.startsWith(start)) return line.slice(start.length);
    if (line.startsWith('7b')) {
      const event = JSON.parse(new TextDecoder().decode(fromHex(line)));
      if (event.name === name) return event.payload;
    }
  }
  return undefined;
}

/**
 * The settings that a guard was started with, for example its `docker_compose_file`. Throws if the
 * machine recorded other ones. Only worth something after `checkGuardProof`.
 */
export function readSettings({ proof, program }: EnclaveGuard): Record<string, unknown> {
  if (readEvent(proof, 'compose-hash') !== toHex(sha256(utf8(program)))) {
    throw new LedgerError('The machine was started with other settings than this guard shows');
  }
  return JSON.parse(program);
}

/**
 * Everything that runs on the machine of a guard besides its program, and what of that is unknown. Only
 * worth something after `checkGuardProof`. Throws like `readSettings`.
 */
export function inspectGuard(guard: EnclaveGuard): GuardProgram {
  const {
    docker_compose_file: compose,
    runner,
    pre_launch_script: first,
    init_script: early,
    allowed_envs: changeable,
    requirements,
    ...others
  } = readSettings(guard) as Record<string, any>;
  const measured = MEASURED.map(([from, to]) => guard.proof.quote.slice(2 * from, 2 * to));
  const system = SYSTEMS.find((known) => known.measured.join() === measured.join())?.name;
  const scripts: string[] = [first ?? [], early ?? []].flat();
  const { ephemeral_data_disk: startsEmpty, ...demands } = requirements ?? {};
  const unknown = [...Object.keys(others), ...Object.keys(demands)].filter((name) => !HARMLESS_SETTINGS.has(name));
  const doubts = [
    !system && 'a system that we do not know',
    runner !== 'docker-compose' && `a program that ${runner} starts`,
    scripts.some((script) => !PLATFORM_SCRIPTS.includes(toHex(sha256(utf8(script))))) &&
      'a script that we do not know',
    changeable?.length && `settings that its operator can change: ${changeable.join(', ')}`,
    !startsEmpty && 'a disk that keeps files when it restarts',
    unknown.length && `settings that we do not know: ${unknown.join(', ')}`,
  ];
  return { system, compose: String(compose), doubts: doubts.filter((doubt) => typeof doubt === 'string') };
}

/** Records a proof on the ledger, so that the guard may sign. Anyone can do that. */
export async function submitGuardProof(
  payer: Keypair,
  proof: GuardProof,
  network: NetworkName = 'testnet'
): Promise<SubmittedTx> {
  const operation = Operation.invokeContractFunction({
    contract: NETWORKS[network].enclaveVerifierId,
    function: 'attest',
    args: [...evidence(proof), bytes(proof.key), u64(proof.validUntil)],
  });
  const tx = await simulateAndSign(server(network), payer, operation);
  return submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
}

/** Until when the ledger lets a guard sign with `key`, in seconds since 1970. 0 if it does not. */
export async function readProvenUntil(
  identity: string,
  key: string,
  network: NetworkName = 'testnet'
): Promise<number> {
  const entry = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Guard'), bytes(identity), bytes(key)]);
  const { enclaveVerifierId } = NETWORKS[network];
  const [until] = await readValues([dataKey(enclaveVerifierId, entry)], network);
  return Number(until ?? 0);
}

/** Asks a guard in an enclave for its proof. */
export async function readEnclaveGuard(url: string): Promise<EnclaveGuard> {
  let body: { publicKey?: string } & Partial<EnclaveGuard>;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    body = await res.json();
  } catch {
    throw new LedgerError(`The guard at ${url} does not answer, so nothing was paid`);
  }
  const { publicKey: identity, proof, program = '' } = body;
  if (!identity || !isEnclaveIdentity(identity) || !proof) {
    throw new LedgerError(`The guard at ${url} does not run in an enclave`);
  }
  return { identity, proof, program };
}

/**
 * The proof that the ledger still needs before the guard of `account` can sign, or undefined. A guard
 * has a new key whenever it starts, and a proof counts for some days only.
 */
export async function findMissingProof(account: PayingAccount): Promise<GuardProof | undefined> {
  const { network, remoteGuard } = account;
  if (!remoteGuard || !isEnclaveIdentity(remoteGuard.publicKey)) return undefined;
  const { identity, proof } = await readEnclaveGuard(remoteGuard.url);
  if (identity !== remoteGuard.publicKey) {
    throw new LedgerError(
      `The guard at ${remoteGuard.url} is another program than the owner trusts, or runs on another machine. Its identity is ${identity}`
    );
  }
  const until = await readProvenUntil(identity, proof.key, network);
  return until > Date.now() / 1000 + MIN_SECONDS_LEFT ? undefined : proof;
}
