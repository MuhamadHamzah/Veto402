#!/usr/bin/env node
// Puts the contracts on Stellar Mainnet that an OpenZeppelin wallet needs for Veto402:
//
//   verifier  contracts/veto-mldsa-verifier: checks the post-quantum signature of the AI guard
//   policy    contracts/veto-policy: the owner's sentence, the limits and the approved shops
//   enclave   contracts/veto-enclave-verifier: the same as the verifier, for a guard in an enclave
//
// They hold no money, serve every wallet, and nobody can change them, not even whoever runs this.
// So it has to run only once.
//
//   node scripts/launch-mainnet.mjs            real money: about 24 XLM for the enclave verifier
//   node scripts/launch-mainnet.mjs --testnet  rehearsal with free money
//   node scripts/launch-mainnet.mjs --key <file>   if the key is not in .stellar here
//
// Needs `pnpm build` first. The script makes its own key, shows its address and waits for the money.
// It can be stopped and started again: it looks at the ledger and continues where it stopped.
//
// .stellar/mainnet-launch-key.json   the secret key, never commit this
// docs/mainnet.json                  addresses and transactions, public
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ledger, root, sdk, stellar } from './lib/testnet.mjs';

const { Account, Address, Keypair, Networks, Operation, StrKey, TransactionBuilder, rpc, xdr } =
  stellar;

const NETWORKS = {
  mainnet: {
    id: 'stellar:pubnet',
    passphrase: Networks.PUBLIC,
    rpc: ['https://mainnet.sorobanrpc.com', 'https://rpc.lightsail.network'],
    explorer: 'https://stellar.expert/explorer/public',
    /** Most XLM that this script may ever spend, whatever a server says that something costs. */
    budget: 55,
    publicFile: 'docs/mainnet.json',
  },
  testnet: {
    id: 'stellar:testnet',
    passphrase: Networks.TESTNET,
    rpc: ['https://soroban-testnet.stellar.org'],
    explorer: 'https://stellar.expert/explorer/testnet',
    budget: 100,
    publicFile: '.stellar/testnet-launch.json', // Nobody needs the rehearsal, so it stays out of git.
  },
};
const { values: args } = parseArgs({
  options: { testnet: { type: 'boolean', default: false }, key: { type: 'string' } },
});
const name = args.testnet ? 'testnet' : 'mainnet';
const net = NETWORKS[name];

/**
 * The contracts that run on Testnet, by the SHA-256 of their code. `scripts/verify-contracts.sh`
 * shows that this code is built from this repository.
 */
const CONTRACTS = [
  {
    what: 'verifier',
    testnetId: ledger.TESTNET_VERIFIER_ID,
    codeHash: '344e4f31e4e0950c0db754168303049bd26b0126c0a0ccdf5a49b578f88703aa',
  },
  {
    what: 'policy',
    testnetId: ledger.TESTNET_POLICY_ID,
    codeHash: '18edfe1a8d9bad437150a6f1fccc151505fcfd35598e96a6c7cd9b4dedb8736b',
  },
  {
    what: 'enclave',
    testnetId: sdk.NETWORKS.testnet.enclaveVerifierId,
    codeHash: '783e92b735aed92d7546194ff119a3c0836848431475445a377c4cc037e51688',
  },
];

const XLM = 10_000_000;
/** Bid for a place in the next ledger. The network usually charges far less. */
const INCLUSION_FEE = 100_000;
/** An account keeps 1 XLM for good. The rest is for two small transactions and changing prices. */
const RESERVE = 1.5 * XLM;
const TX_SECONDS = 90;

const sha256 = (data) => createHash('sha256').update(data).digest();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const txUrl = (hash) => `${net.explorer}/tx/${hash}`;

// ---------------------------------------------------------------------------
// Key and progress
// ---------------------------------------------------------------------------

const publicFile = resolve(root, net.publicFile);
const launch = existsSync(publicFile)
  ? JSON.parse(readFileSync(publicFile, 'utf8'))
  : { network: net.id, contracts: {}, transactions: {}, feesPaid: 0 };

const secretFile = args.key ?? resolve(root, `.stellar/${name}-launch-key.json`);
if (!existsSync(secretFile)) {
  if (args.key || launch.contracts.verifier) {
    throw new Error(`${secretFile} does not exist, but the launch has begun with a key. Use --key`);
  }
  mkdirSync(resolve(root, '.stellar'), { recursive: true });
  const secret = { payer: Keypair.random().secret() };
  writeFileSync(secretFile, `${JSON.stringify(secret, null, 2)}\n`, { mode: 0o600 });
}
const payer = Keypair.fromSecret(JSON.parse(readFileSync(secretFile, 'utf8')).payer);
const save = () => writeFileSync(publicFile, `${JSON.stringify(launch, null, 2)}\n`);

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

async function connect() {
  for (const url of net.rpc) {
    try {
      const server = new rpc.Server(url, { timeout: 20_000 });
      if ((await server.getNetwork()).passphrase === net.passphrase) return server;
    } catch {
      // Try the next one.
    }
  }
  throw new Error(`No RPC server of Stellar ${name} answers. Try again later`);
}
const srv = await connect();

const readEntry = async (key) => (await srv.getLedgerEntries(key)).entries[0]?.val;

/** What the payer has, in stroops. Null while the account does not exist. */
async function balance() {
  const accountId = payer.xdrPublicKey();
  const entry = await readEntry(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })));
  return entry ? Number(entry.account.balance) : null;
}

const hasCode = async (codeHash) => {
  const hash = Buffer.from(codeHash, 'hex');
  return Boolean(await readEntry(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }))));
};

/** SHA-256 of the code that a contract runs, or undefined if there is no such contract. */
const codeOf = async (contract) => {
  const entry = await readEntry(ledger.instanceKey(contract));
  return entry && ledger.toHex(entry.contractData.val.instance.executable.wasmHash.toXDR());
};

let sequence = 0n;
/** The payer's account, once the RPC server has seen its last transaction. */
async function loadPayer() {
  for (let i = 0; i < 30; i += 1) {
    const account = await srv.getAccount(payer.publicKey());
    if (BigInt(account.sequenceNumber()) >= sequence) return account;
    await sleep(1000);
  }
  throw new Error('The RPC server is behind. Start the script again');
}

/** Fills in the resources and the price of one operation. */
async function prepare(operation, source) {
  const tx = new TransactionBuilder(source ?? (await loadPayer()), {
    fee: String(INCLUSION_FEE),
    networkPassphrase: net.passphrase,
  })
    .addOperation(operation)
    .setTimeout(TX_SECONDS)
    .build();
  const sim = await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return rpc.assembleTransaction(tx, sim).build();
}

async function send(tx) {
  const mostSpent = (launch.feesPaid + Number(tx.fee)) / XLM;
  if (mostSpent > net.budget) {
    throw new Error(`Stopped: this could cost ${mostSpent} XLM, more than ${net.budget} XLM`);
  }
  tx.sign(payer);
  const sent = await srv.sendTransaction(tx);
  if (sent.status !== 'PENDING') {
    throw new Error(`Stellar did not accept the transaction (${sent.status}). Try again later`);
  }
  sequence = BigInt(tx.sequence);
  const deadline = Date.now() + (TX_SECONDS + 30) * 1000;
  while (Date.now() < deadline) {
    await sleep(2000);
    const result = await srv.getTransaction(sent.hash).catch(() => ({ status: 'NOT_FOUND' }));
    if (result.status === 'NOT_FOUND') continue;
    launch.feesPaid += Number(result.resultXdr.feeCharged);
    save();
    if (result.status !== 'SUCCESS') throw new Error(`${txUrl(sent.hash)} is ${result.status}`);
    return sent.hash;
  }
  throw new Error(`${txUrl(sent.hash)} did not reach a ledger. Start the script again`);
}

/** Does `work` unless the ledger shows that it is done already. */
async function step(title, id, isDone, work) {
  if (await isDone()) {
    console.log(`  done  ${title}`);
    return;
  }
  const hash = await work();
  launch.transactions[id] = hash;
  save();
  console.log(`  ✓     ${title}\n        ${txUrl(hash)}`);
}

// ---------------------------------------------------------------------------
// The launch
// ---------------------------------------------------------------------------

const saltFor = (what) => sha256(`veto402:${what}`);
/** Address of the contract that the payer creates with this salt, known before it exists. */
const contractId = (what) =>
  StrKey.encodeContract(
    sha256(
      xdr.HashIdPreimage.envelopeTypeContractId(
        new xdr.HashIdPreimageContractId({
          networkId: sha256(net.passphrase),
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
            new xdr.ContractIdPreimageFromAddress({
              address: Address.fromString(payer.publicKey()).toScAddress(),
              salt: saltFor(what),
            })
          ),
        })
      ).toXDR()
    )
  );

// Whatever a server answers, only this exact code may be uploaded.
for (const contract of CONTRACTS) {
  contract.id = contractId(contract.what);
  if (contract.id !== (launch.contracts[contract.what] ?? contract.id)) {
    throw new Error(`Another key launched the ${contract.what}. Nothing was sent`);
  }
  contract.wasm = await ledger.server('testnet').getContractWasmByContractId(contract.testnetId);
  if (sha256(contract.wasm).toString('hex') !== contract.codeHash) {
    throw new Error(`Testnet returned other code for the ${contract.what}. Nothing was sent`);
  }
}

console.log(`\nVeto402 on Stellar ${name}. These addresses are final:\n`);
for (const { what, id } of CONTRACTS) console.log(`  ${what.padEnd(9)} ${id}`);
Object.assign(launch.contracts, Object.fromEntries(CONTRACTS.map(({ what, id }) => [what, id])));
save();

// Whether the money is enough for everything, before any of it is spent.
let needed = 0;
for (const { id, wasm, codeHash } of CONTRACTS) {
  if (await codeOf(id)) continue;
  needed ||= RESERVE;
  if (await hasCode(codeHash)) continue;
  const source = new Account(payer.publicKey(), '0'); // It need not exist to ask for the price.
  const upload = await prepare(Operation.uploadContractWasm({ wasm }), source);
  needed += Number(upload.fee);
}
const missing = async () => needed - ((await balance()) ?? 0);

if (name === 'testnet' && (await missing()) > 0) await ledger.fundWithFriendbot(payer.publicKey());
for (let asked; ; await sleep(5000)) {
  const left = await missing().catch(() => asked); // A server may fail to answer once.
  if (left <= 0) break;
  if (left === asked) continue;
  asked = left;
  console.log(`
Send at least ${Math.ceil((left / XLM) * 10) / 10} XLM to this address. It needs no memo:

  ${payer.publicKey()}

What is left pays for later transactions of this account.
Waiting for the money. You can also stop with Ctrl+C and start again later.`);
}
console.log(`\nPaid by ${payer.publicKey()}, which has ${(await balance()) / XLM} XLM\n`);

for (const { what, id, wasm, codeHash } of CONTRACTS) {
  await step(
    `Uploaded the code of the ${what}, the same as on Testnet`,
    `${what}Upload`,
    () => hasCode(codeHash),
    async () => send(await prepare(Operation.uploadContractWasm({ wasm })))
  );
  await step(
    `Created the ${what} ${id}`,
    `${what}Create`,
    async () => Boolean(await codeOf(id)),
    async () => {
      const operation = Operation.createCustomContract({
        address: Address.fromString(payer.publicKey()),
        wasmHash: Buffer.from(codeHash, 'hex'),
        salt: saltFor(what),
      });
      return send(await prepare(operation));
    }
  );
  if ((await codeOf(id)) !== codeHash) throw new Error(`${id} runs other code`);
}

console.log(`
All contracts are live on Stellar ${name}.
Network fees: ${launch.feesPaid / XLM} XLM. Left: ${(await balance()) / XLM} XLM.
Addresses and transactions: ${net.publicFile}`);
