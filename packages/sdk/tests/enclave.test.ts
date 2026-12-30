import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NETWORKS,
  checkGuardProof,
  createGuardService,
  findMissingProof,
  inspectGuard,
  openAgentAccount,
  openAgentVault,
  openEnclave,
  openTestnetVault,
  readEnclaveGuard,
  readSettings,
  submitGuardProof,
  type EnclaveGuard,
  type MldsaSigner,
} from '../src/index.js';
import { toHex } from '../src/ledger.js';

// Only the ledger is simulated. The guard and its machine answer real requests.
const ledger = vi.hoisted(() => ({
  readContract: vi.fn(),
  readValues: vi.fn(),
  simulateAndSign: vi.fn(async (..._: unknown[]) => ({ toXDR: () => 'signed' })),
  submitAndConfirm: vi.fn(),
  sleep: vi.fn(async () => undefined),
}));
vi.mock('../src/ledger.js', async (original) => ({
  ...(await original<typeof import('../src/ledger.js')>()),
  ...ledger,
}));

const DAY = 86_400;
const sha256 = (...parts: Array<string | Uint8Array>) =>
  parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

/** What a real machine hashed when it started a program. */
const REAL_LOG = readFileSync(
  new URL('../../../contracts/veto-enclave-verifier/fixtures/dstack-getquote.hex', import.meta.url),
  'utf8'
)
  .trim()
  .split(/\r?\n/)
  .slice(1);
/** The same events as the machine tells them to a program. */
const REAL_EVENTS = REAL_LOG.map((hex) => {
  const bytes = Buffer.from(hex, 'hex');
  const [, name = ''] = bytes.subarray(4).toString('latin1').split(':', 2);
  return {
    imr: 3,
    event_type: bytes.readUInt32LE(0),
    event: name,
    event_payload: bytes.subarray(6 + name.length).toString('hex'),
  };
});

const closers: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const close of closers.splice(0)) close();
});

/** A machine with dstack. Its quote is only what the chip was asked to sign. */
async function startMachine(program = '{"name":"guard"}', events: object[] = REAL_EVENTS) {
  const firmware = { imr: 0, event_type: 1, event: 'firmware', event_payload: '00' };
  const machine = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const answers: Record<string, object> = {
      '/GetQuote': {
        quote: JSON.parse(body).report_data,
        event_log: JSON.stringify([firmware, ...events]),
      },
      '/Info': { tcb_info: JSON.stringify({ app_compose: program }) },
    };
    res.end(JSON.stringify(answers[req.url!]));
  });
  const name = `veto-${randomUUID()}`;
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name);
  await new Promise<void>((done) => machine.listen(socketPath, done));
  const stop = () => void machine.close();
  closers.push(stop);
  return { socketPath, stop };
}

/** The guard as a service, as an agent finds it. */
async function publish(enclave: EnclaveGuard & { signer: MldsaSigner }) {
  const service = createGuardService({ signer: enclave.signer, enclave });
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
  closers.push(() => service.close());
  return `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  // In this contract, the identity is the hash of the log.
  ledger.readContract.mockImplementation(async (_srv, _id, _function, args: xdr.ScVal[]) => {
    const [quote, log] = args.map((arg) => scValToNative(arg));
    return { identity: Buffer.from(sha256(...log), 'hex'), report_data: quote };
  });
  ledger.readValues.mockResolvedValue([undefined]);
});

describe('A guard in an enclave', () => {
  it('makes a key and lets the chip sign it together with a date', async () => {
    const guard = await openEnclave(await startMachine('{"name":"my guard"}'));
    const { key, validUntil, quote, log } = guard.proof;
    expect(key).toBe(sha256(guard.signer.publicKey));
    expect(validUntil).toBeGreaterThan(now() + 7 * DAY - 60);
    const date = Buffer.alloc(8);
    date.writeBigUInt64BE(BigInt(validUntil));
    const statement = sha256('veto402:enclave-key:v1', Buffer.from(key, 'hex'), date);
    expect(quote).toBe(statement + '00'.repeat(32));
    // The contract hashes these lines again, so they have to be what the machine hashed.
    expect(log).toEqual(REAL_LOG);
    expect(guard.identity).toBe(sha256(...REAL_LOG.map((line) => Buffer.from(line, 'hex'))));
    expect(guard.program).toBe('{"name":"my guard"}');
  });

  it('has a new key after every start, but the same identity', async () => {
    const machine = await startMachine();
    const [first, second] = [await openEnclave(machine), await openEnclave(machine)];
    expect(second.identity).toBe(first.identity);
    expect(second.proof.key).not.toBe(first.proof.key);
  });

  it('understands the newer log, in which an event says itself what was hashed', async () => {
    const event = { imr: 3, event_type: 1, event: 'app', event_payload: 'aa', preimage: 'c0ffee' };
    const guard = await openEnclave(await startMachine(undefined, [event]));
    expect(guard.proof.log).toEqual(['c0ffee']);
  });

  it('renews its proof every day and keeps the old one if that fails', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
    const machine = await startMachine();
    const onError = vi.fn();
    const guard = await openEnclave({ ...machine, onError });
    const first = guard.proof;
    vi.advanceTimersByTime(DAY * 1000);
    await vi.waitFor(() => expect(guard.proof).not.toBe(first));
    const second = guard.proof;
    expect(second.key).toBe(first.key);
    expect(second.validUntil).toBeGreaterThanOrEqual(first.validUntil + DAY);

    machine.stop();
    vi.advanceTimersByTime(DAY * 1000);
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(guard.proof).toBe(second);
  });

  it('asks the other network if one does not answer, but not forever', async () => {
    const machine = await startMachine();
    const onError = vi.fn();
    ledger.readContract.mockRejectedValueOnce(new Error('busy'));
    await expect(openEnclave({ ...machine, onError })).resolves.toBeTruthy();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(ledger.readContract.mock.calls.map(([, contract]) => contract)).toEqual([
      NETWORKS.testnet.enclaveVerifierId,
      NETWORKS.mainnet.enclaveVerifierId,
    ]);
    ledger.readContract.mockRejectedValue(new Error('This proof is forged'));
    await expect(openEnclave({ ...machine, onError })).rejects.toThrow('This proof is forged');
    expect(onError).toHaveBeenCalledTimes(5);
  });

  it('does not start on an ordinary computer', async () => {
    const socketPath = join(tmpdir(), 'no-machine.sock');
    await expect(openEnclave({ socketPath })).rejects.toThrow(/not an enclave with dstack/);
  });
});

describe('The settings of a guard', () => {
  const program = '{"docker_compose_file":"services: {}"}';
  const payload = sha256(program);
  const old = { imr: 3, event_type: 0x08000001, event: 'compose-hash', event_payload: payload };
  const text = JSON.stringify({ name: 'compose-hash', payload, type: 0x08000001 });
  const newer = { ...old, preimage: Buffer.from(text).toString('hex') };

  it.each([
    ['older', old],
    ['newer', newer],
  ])('are the ones that the machine recorded, in the %s format', async (_, event) => {
    const events = [REAL_EVENTS[0]!, event, { ...old, event_payload: 'ab'.repeat(32) }];
    const guard = await openEnclave(await startMachine(program, events));
    expect(readSettings(guard)).toEqual({ docker_compose_file: 'services: {}' });
    const lie = { ...guard, program: program.replace('{}', '{evil: {}}') };
    expect(() => readSettings(lie)).toThrow(/other settings than this guard shows/);
  });
});

describe('The machine of a guard', () => {
  const published: EnclaveGuard = JSON.parse(
    readFileSync(new URL('../../../apps/web/public/enclave-guard.json', import.meta.url), 'utf8')
  );
  const settings: Record<string, unknown> = { ...readSettings(published), requirements: { ephemeral_data_disk: true } };
  /** Our guard, as if its machine had been started with other settings. */
  const startedWith = (changes: object): EnclaveGuard => {
    const program = JSON.stringify({ ...settings, ...changes });
    const log = [Buffer.from('\x01\0\0\x08:compose-hash:', 'latin1').toString('hex') + sha256(program)];
    return { ...published, program, proof: { ...published.proof, log } };
  };

  it('runs a system, scripts and settings that we know', () => {
    expect(inspectGuard(startedWith({}))).toEqual({
      system: 'dstack 0.6.7',
      compose: settings.docker_compose_file,
      doubts: [],
    });
  });

  it.each([
    ['a script that we do not know', { pre_launch_script: 'cat /proc/*/mem' }],
    ['a script that we do not know', { init_script: ['cat /proc/*/mem'] }],
    ['settings that its operator can change: IMAGE, HOST', { allowed_envs: ['IMAGE', 'HOST'] }],
    ['a program that bash starts', { runner: 'bash' }],
    ['a disk that keeps files when it restarts', { requirements: undefined }],
    ['settings that we do not know: bash_script', { bash_script: 'cat /proc/*/mem' }],
  ])('is suspicious if it has %s', (doubt, changes) => {
    expect(inspectGuard(startedWith(changes)).doubts).toEqual([doubt]);
  });

  it.each([184, 376, 424, 472])('is suspicious if the chip measured another system (byte %i)', (at) => {
    const guard = startedWith({});
    const quote = Buffer.from(guard.proof.quote, 'hex');
    quote[at]! ^= 1;
    const inspected = inspectGuard({ ...guard, proof: { ...guard.proof, quote: quote.toString('hex') } });
    expect(inspected).toMatchObject({ system: undefined, doubts: ['a system that we do not know'] });
  });
});

describe('The proof of an enclave', () => {
  it('counts only for its own key and date', async () => {
    const { proof, identity } = await openEnclave(await startMachine());
    await expect(checkGuardProof(proof)).resolves.toBe(identity);
    const lies = [{ key: 'ab'.repeat(32) }, { validUntil: proof.validUntil + 1 }];
    for (const lie of lies) {
      await expect(checkGuardProof({ ...proof, ...lie })).rejects.toThrow(/another key or another date/);
    }
  });

  it('can be recorded by anyone', async () => {
    const { proof } = await openEnclave(await startMachine());
    await submitGuardProof(Keypair.random(), proof);
    const [, , operation] = ledger.simulateAndSign.mock.calls[0]!;
    const { invokeContract: call } = (operation as any).body.invokeHostFunctionOp.hostFunction;
    expect(Buffer.from(call.functionName.bytes).toString()).toBe('attest');
    const [quote, log, key, until] = call.args.map((arg: xdr.ScVal) => scValToNative(arg));
    const sent = { key: toHex(key), validUntil: Number(until), quote: toHex(quote), log: log.map(toHex) };
    expect(sent).toEqual(proof);
    expect(ledger.submitAndConfirm).toHaveBeenCalledWith('signed', 'SUCCESS', 'testnet');
  });
});

describe('An agent with a guard in an enclave', () => {
  const contractId = openTestnetVault({ seed: 'wallet' }).contractId;
  const open = (url: string, publicKey: string) =>
    openAgentAccount({ contractId, seed: 'agent', guard: { url, publicKey } });

  it('names the program instead of a key, and holds no key of the guard', async () => {
    const identity = 'ab'.repeat(32);
    const account = open('https://guard.example', identity);
    expect(account).toMatchObject({
      verifierId: NETWORKS.testnet.enclaveVerifierId,
      remoteGuard: { url: 'https://guard.example', publicKey: identity },
    });
    expect(account.riskSigner).toBeUndefined();
    const guard = { url: 'https://guard.example', publicKey: identity };
    expect(() => openAgentVault({ seed: 'agent', guard })).toThrow(/Only a smart account can/);
  });

  it.each([
    ['is not on the ledger', undefined, true],
    ['ends in a minute', 60, true],
    ['counts for another day', DAY, false],
  ])('sends the proof if it %s', async (_, secondsLeft, missing) => {
    const guard = await openEnclave(await startMachine());
    ledger.readValues.mockResolvedValue([secondsLeft && BigInt(now() + secondsLeft)]);
    const proof = await findMissingProof(open(await publish(guard), guard.identity));
    expect(proof).toEqual(missing ? guard.proof : undefined);
  });

  it('refuses a guard that is another program', async () => {
    const [mine, other] = await Promise.all([
      openEnclave(await startMachine('{}', REAL_EVENTS)),
      openEnclave(await startMachine('{}', REAL_EVENTS.slice(1))),
    ]);
    await expect(findMissingProof(open(await publish(other), mine.identity))).rejects.toThrow(
      `another program than the owner trusts, or runs on another machine. Its identity is ${other.identity}`
    );
  });

  it('refuses a guard without an enclave, and one that is down', async () => {
    const { signer } = await openEnclave(await startMachine());
    const service = createGuardService({ signer });
    await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
    closers.push(() => service.close());
    const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
    await expect(readEnclaveGuard(url)).rejects.toThrow(/does not run in an enclave/);
    await expect(readEnclaveGuard('http://127.0.0.1:1')).rejects.toThrow(/does not answer/);
  });

  it('needs no proof for a guard with a key of its own', async () => {
    const account = openAgentAccount({ contractId, seed: 'agent' });
    await expect(findMissingProof(account)).resolves.toBeUndefined();
  });

  it('can check the guard in a browser too', async () => {
    const guard = await openEnclave(await startMachine('{"name":"guard"}'));
    const url = await publish(guard);
    const res = await fetch(url);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const { identity, proof, program } = guard;
    expect(await readEnclaveGuard(url)).toEqual({ identity, proof, program });
  });
});
