/** The guard's side of an enclave. It works on machines with dstack, for example at Phala Cloud. */
import { request } from 'node:http';
import { checkGuardProof, reportData, type EnclaveGuard, type GuardProof } from './enclave.js';
import { sleep, toHex } from './ledger.js';
import { MldsaSigner } from './mldsa.js';
import { NETWORKS, type NetworkName } from './network.js';
import { sha256 } from './payment.js';

/** Where dstack answers the programs that run on it. */
const SOCKET = '/var/run/dstack.sock';
const DAY_SECONDS = 86_400;
/** The contract accepts at most 30 days. */
const PROOF_DAYS = 7;
/** The register that holds the program. The others hold the machine and its system. */
const PROGRAM_REGISTER = 3;
const ATTEMPTS = 5;
const RETRY_MS = 2000;

interface MachineEvent {
  imr: number;
  event_type: number;
  event: string;
  event_payload: string;
  /** What was hashed, in hex. Only present in the newer format. */
  preimage?: string;
}

function ask(socketPath: string, path: string, body: object): Promise<any> {
  return new Promise((done, fail) => {
    const headers = { 'Content-Type': 'application/json' };
    const req = request({ socketPath, path, method: 'POST', headers, timeout: 30_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', fail);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) return fail(new Error(`${path} failed: ${text.slice(0, 200)}`));
        try {
          done(JSON.parse(text));
        } catch (err) {
          fail(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('dstack does not answer')));
    req.on('error', (err: NodeJS.ErrnoException) =>
      fail(err.syscall === 'connect' ? new Error(`This is not an enclave with dstack: ${err.message}`) : err)
    );
    req.end(JSON.stringify(body));
  });
}

/** The bytes that the machine hashed for an event. */
function hashedBytes({ event_type, event, event_payload, preimage }: MachineEvent): string {
  if (preimage) return preimage;
  const type = Buffer.alloc(4);
  type.writeUInt32LE(event_type);
  return Buffer.concat([type, Buffer.from(`:${event}:`), Buffer.from(event_payload, 'hex')]).toString('hex');
}

/** Has the chip prove that `signer` belongs to this program, for the next days. */
async function prove(signer: MldsaSigner, socketPath: string): Promise<GuardProof> {
  const key = sha256(signer.publicKey);
  const validUntil = Math.floor(Date.now() / 1000) + PROOF_DAYS * DAY_SECONDS;
  const { quote, event_log: events } = await ask(socketPath, '/GetQuote', {
    report_data: reportData(key, validUntil),
  });
  const log = (JSON.parse(events) as MachineEvent[])
    .filter(({ imr }) => imr === PROGRAM_REGISTER)
    .map(hashedBytes);
  return { key: toHex(key), validUntil, quote, log };
}

/** Asks the contract which program this is. The answer is the same on every network. */
async function identify(proof: GuardProof, onError?: (err: unknown) => void): Promise<string> {
  const networks = Object.keys(NETWORKS) as NetworkName[];
  for (let failed = 0; ; ) {
    try {
      return await checkGuardProof(proof, networks[failed % networks.length]);
    } catch (err) {
      failed += 1;
      if (failed === ATTEMPTS) throw err;
      onError?.(err);
      await sleep(failed * RETRY_MS);
    }
  }
}

/**
 * Makes a guard key that never leaves the memory of this enclave, and the proof of it. The proof is
 * renewed every day. Throws outside of an enclave, or if the contract does not accept the proof.
 */
export async function openEnclave(
  opts: { socketPath?: string; onError?: (err: unknown) => void } = {}
): Promise<EnclaveGuard & { signer: MldsaSigner }> {
  const { socketPath = SOCKET, onError } = opts;
  const signer = MldsaSigner.generate('ML-DSA-44');
  const [proof, { tcb_info: info }] = await Promise.all([
    prove(signer, socketPath),
    ask(socketPath, '/Info', {}),
  ]);
  const { app_compose: program } = typeof info === 'string' ? JSON.parse(info) : info;
  const identity = await identify(proof, onError);
  const guard = { signer, identity, proof, program: String(program) };
  const renew = () => prove(signer, socketPath).then((next) => (guard.proof = next), onError);
  setInterval(renew, DAY_SECONDS * 1000).unref();
  return guard;
}
