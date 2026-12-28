#!/usr/bin/env node
// Proves on Stellar Mainnet, with real money, what the demos show on Testnet: an AI agent buys from
// an x402 shop what the owner has written down. Whoever steals the agent's key can pay nothing with
// it, not even to that shop. And the agent cannot steal, not even when the AI guard is fooled as well.
//
//   node scripts/mainnet-proof.mjs            real money, see NETWORKS.mainnet.budget
//   node scripts/mainnet-proof.mjs --testnet  rehearsal with free money
//
// Needs `pnpm build` first. The script makes its own key, shows its address and waits for the money.
// It can be stopped and started again: it looks at the ledger and continues where it stopped.
//
// .stellar/mainnet-proof-key.json   secret keys, never commit this
// docs/mainnet-proof.json           addresses and transactions, public
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ledger, payment, root, sdk, stellar } from './lib/testnet.mjs';

const { Address, Asset, Keypair, Networks, Operation, TransactionBuilder, rpc, scvSortedMap, xdr } =
  stellar;
const { addr, i128, sleep, toHex } = ledger;

const NETWORKS = {
  mainnet: {
    passphrase: Networks.PUBLIC,
    rpc: ['https://mainnet.sorobanrpc.com', 'https://rpc.lightsail.network'],
    explorer: 'https://stellar.expert/explorer/public',
    x402: sdk.STELLAR_IDENTIFIERS.PUBNET_NETWORK,
    shop: 'https://stellar.org/x402-demo/api/protected/mainnet',
    usdcIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    // https://github.com/stellar/smart-account-kit/blob/main/docs/deployments-stellar-accounts-0.8-2026-10-25.md
    ed25519Verifier: 'CBOOZV2BK5OETGL4Q4KGEBESPRLJFN7DOFWDT7OZGLD7EQEZUVOWUEMC',
    /** Most XLM that the script may pay in network fees, and that the USDC may cost. */
    budget: 29,
    usdcCost: '1.5',
  },
  testnet: {
    passphrase: Networks.TESTNET,
    rpc: ['https://soroban-testnet.stellar.org'],
    explorer: 'https://stellar.expert/explorer/testnet',
    x402: sdk.STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    shop: 'https://stellar.org/x402-demo/api/protected/testnet',
    usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    ed25519Verifier: ledger.OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID,
    budget: 5000,
    usdcCost: '2000',
  },
};
const name = process.argv.includes('--testnet') ? 'testnet' : 'mainnet';
const net = NETWORKS[name];

const XLM = 10_000_000;
/** Bid for a place in the next ledger. The network usually charges far less. */
const INCLUSION_FEE = 100_000;
/** USDC that goes to the wallet: enough for the purchase, and something to steal. */
const USDC_AMOUNT = '0.05';
const LIMITS = {
  perTxCap: '200000', // 0.02 USDC
  dailyCap: '500000', // 0.05 USDC
  /** What the shop calls its only product. */
  purpose: 'Access to protected content',
};
const TX_SECONDS = 90;
const OWNER_RULE = 0;
const AGENT_RULE = 1;

const usdc = new Asset('USDC', net.usdcIssuer);
const usdcContract = usdc.contractId(net.passphrase);
const sha256 = (data) => createHash('sha256').update(data).digest();
const txUrl = (hash) => `${net.explorer}/tx/${hash}`;

// ---------------------------------------------------------------------------
// Keys and progress
// ---------------------------------------------------------------------------

const secretFile = resolve(root, `.stellar/${name}-proof-key.json`);
// Nobody needs the rehearsal, so it stays out of git.
const publicPath = `${name === 'mainnet' ? 'docs' : '.stellar'}/${name}-proof.json`;
const publicFile = resolve(root, publicPath);
if (!existsSync(secretFile)) {
  mkdirSync(resolve(root, '.stellar'), { recursive: true });
  const keys = { owner: Keypair.random().secret(), agentSeed: randomBytes(32).toString('hex') };
  writeFileSync(secretFile, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
}
const secrets = JSON.parse(readFileSync(secretFile, 'utf8'));
const owner = Keypair.fromSecret(secrets.owner);
const agent = payment.agentKey(secrets.agentSeed);
const { riskSigner: guard, riskCommitment: guardKey } = payment.localGuard(secrets.agentSeed);

const proof = existsSync(publicFile)
  ? JSON.parse(readFileSync(publicFile, 'utf8'))
  : { network: net.x402, feesPaid: 0, contracts: {}, transactions: {} };
const save = () => writeFileSync(publicFile, `${JSON.stringify(proof, null, 2)}\n`);

// ---------------------------------------------------------------------------
// Sending transactions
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

const readEntry = async (key) => (await srv.getLedgerEntries(key)).entries[0];
const exists = async (contract) => Boolean(await readEntry(ledger.instanceKey(contract)));

/** What the owner has, in stroops. Null while the account does not exist. */
async function ownerBalance() {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: owner.xdrPublicKey() })
  );
  const entry = await readEntry(key);
  return entry ? Number(entry.val.account.balance) : null;
}

let sequence = 0n;
/** The owner's account, once the RPC server has seen its last transaction. */
async function loadOwner() {
  for (let i = 0; i < 30; i += 1) {
    const account = await srv.getAccount(owner.publicKey());
    if (BigInt(account.sequenceNumber()) >= sequence) return account;
    await sleep(1000);
  }
  throw new Error('The RPC server is behind. Start the script again');
}

async function build(operations, fee = INCLUSION_FEE) {
  const tx = new TransactionBuilder(await loadOwner(), {
    fee: String(fee),
    networkPassphrase: net.passphrase,
  });
  for (const operation of operations) tx.addOperation(operation);
  return tx.setTimeout(TX_SECONDS).build();
}

/** Fills in the resources of a contract call. Throws what the contract answered if it refuses. */
async function simulate(operation) {
  const tx = await build([operation]);
  const sim = await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw ledger.toTestnetError(sim);
  if (rpc.Api.isSimulationRestore(sim)) throw new Error('A contract is archived. Restore it first');
  return { sim, tx: rpc.assembleTransaction(tx, sim).build() };
}

async function send(tx, expected = 'SUCCESS') {
  // Whatever a server says a transaction costs.
  const mostSpent = (proof.feesPaid + Number(tx.fee)) / XLM;
  if (mostSpent > net.budget) {
    throw new Error(`Stopped: fees could reach ${mostSpent} XLM, more than ${net.budget} XLM`);
  }
  tx.sign(owner);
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
    proof.feesPaid += Number(result.resultXdr.feeCharged);
    save();
    if (result.status !== expected) throw new Error(`${txUrl(sent.hash)} is ${result.status}`);
    return sent.hash;
  }
  throw new Error(`${txUrl(sent.hash)} did not reach a ledger. Start the script again`);
}

/** Does `work` unless the ledger shows that it is done already. */
async function step(title, id, isDone, work) {
  if (await isDone()) {
    console.log(`  done     ${title}`);
    return;
  }
  const hash = await work();
  proof.transactions[id] = hash;
  save();
  console.log(`  ✓        ${title}\n           ${txUrl(hash)}`);
}

// ---------------------------------------------------------------------------
// Calls that the wallet has to authorize
// ---------------------------------------------------------------------------

const external = (verifier, keyData, sigData) => ({
  kind: 'External',
  address: verifier,
  verifierAddress: verifier,
  keyData,
  sigData,
});
const ownerSigner = [net.ed25519Verifier, owner.rawPublicKey()];
const agentSigner = [net.ed25519Verifier, agent.rawPublicKey()];

/**
 * An operation of the wallet, signed by whoever `sign` returns signatures of. The SDK computes the
 * same digest, but only for Testnet: it cannot spend real money.
 */
async function walletCall(call, sign) {
  const { sequence: now } = await srv.getLatestLedger();
  const nonce = (randomBytes(8).readBigUInt64BE() >> 1n).toString();
  const full = {
    account: wallet,
    accountVersion: '0.8',
    nonce,
    signatureExpirationLedger: now + 40,
    ...call,
  };
  const unsigned = payment.signedCallOp(full, []);
  const [entry] = unsigned.body.invokeHostFunctionOp.auth;
  const signaturePayload = sha256(
    xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: sha256(net.passphrase),
        nonce: xdr.Int64.fromString(nonce),
        signatureExpirationLedger: full.signatureExpirationLedger,
        invocation: entry.rootInvocation,
      })
    ).toXDR()
  );
  const digest = sdk.computeOzAuthDigest({
    account: wallet,
    signaturePayload: new Uint8Array(signaturePayload),
    contextRuleIds: [call.contextRuleId],
  });
  if (name === 'testnet' && toHex(digest) !== toHex(payment.callDigest(full))) {
    throw new Error('This script and the SDK sign different things');
  }
  return payment.signedCallOp(full, await sign(digest));
}

/** A payment of the agent. Without `sign`, the AI guard has not signed it. */
const transfer = (payTo, amount, sign) =>
  walletCall(
    {
      contract: usdcContract,
      function: 'transfer',
      args: [addr(wallet), addr(payTo), i128(amount)],
      contextRuleId: AGENT_RULE,
    },
    async (digest) => [
      external(...agentSigner, agent.sign(digest)),
      ...(sign ? [external(proof.contracts.verifier, guardKey, await sign(digest))] : []),
    ]
  );

/** What the owner lets the agent buy. The guard takes it from the ledger, not from the agent. */
async function readPurpose() {
  const rule = [xdr.ScVal.scvSymbol('Rule'), addr(wallet), xdr.ScVal.scvU32(AGENT_RULE)];
  const entry = await readEntry(ledger.dataKey(proof.contracts.policy, xdr.ScVal.scvVec(rule)));
  return String(stellar.scValToNative(entry.val.contractData.val).limits.purpose);
}

/** What the wallet has, in USDC's smallest unit. */
async function walletUsdc() {
  const { balanceEntry } = await srv.getSACBalance(wallet, usdc, net.passphrase);
  return BigInt(balanceEntry?.amount ?? 0);
}

// ---------------------------------------------------------------------------
// The proof
// ---------------------------------------------------------------------------

if (name === 'mainnet' && usdcContract !== sdk.STELLAR_IDENTIFIERS.PUBNET_USDC_SAC) {
  throw new Error('This is not the USDC of Circle');
}

// The same bytes that run on Testnet. CI checks that those are built from this repository.
const [verifierCode, policyCode] = await Promise.all(
  [ledger.TESTNET_VERIFIER_ID, ledger.TESTNET_POLICY_ID].map((id) =>
    ledger.server().getContractWasmByContractId(id)
  )
);
const CONTRACTS = { verifier: verifierCode, policy: policyCode };

const codeKey = (hash) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
const saltFor = (what) => sha256(`veto402-proof:${what}`);
/** Address of the contract that the owner creates with this salt, known before it exists. */
const contractId = (what) =>
  stellar.StrKey.encodeContract(
    sha256(
      xdr.HashIdPreimage.envelopeTypeContractId(
        new xdr.HashIdPreimageContractId({
          networkId: sha256(net.passphrase),
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
            new xdr.ContractIdPreimageFromAddress({
              address: Address.fromString(owner.publicKey()).toScAddress(),
              salt: saltFor(what),
            })
          ),
        })
      ).toXDR()
    )
  );
const wallet = contractId('wallet');

// 1. The money
if ((await ownerBalance()) === null) {
  if (name === 'testnet') await ledger.fundWithFriendbot(owner.publicKey());
  else {
    console.log(`Send ${net.budget + 3} XLM to this address. It needs no memo:\n`);
    console.log(`  ${owner.publicKey()}\n`);
    console.log('Waiting for the money. You can also stop with Ctrl+C and start again later.');
  }
  while ((await ownerBalance()) === null) await sleep(5000);
}
Object.assign(proof.contracts, {
  wallet,
  verifier: contractId('verifier'),
  policy: contractId('policy'),
});
save();
console.log(`\nStellar ${name}, paid by ${owner.publicKey()}`);
console.log(`  ${(await ownerBalance()) / XLM} XLM\n`);

// 2. Our two contracts. First, whether the money is enough for both.
const uploads = {};
for (const [what, wasm] of Object.entries(CONTRACTS)) {
  if (!(await readEntry(codeKey(sha256(wasm))))) {
    uploads[what] = await simulate(Operation.uploadContractWasm({ wasm }));
  }
}
const needed = Object.values(uploads).reduce((sum, { tx }) => sum + Number(tx.fee), 0) + 2.5 * XLM;
const missing = needed - (await ownerBalance());
if (Object.keys(uploads).length > 0 && missing > 0) {
  console.log(
    `Send ${Math.ceil(missing / XLM)} XLM more to ${owner.publicKey()}, then start this again.`
  );
  process.exit(1);
}
for (const [what, wasm] of Object.entries(CONTRACTS)) {
  const hash = sha256(wasm);
  await step(
    `Uploaded the ${what}, the same code as on Testnet`,
    `${what}Upload`,
    () => readEntry(codeKey(hash)),
    async () => send((await simulate(Operation.uploadContractWasm({ wasm }))).tx)
  );
  await step(
    `Created the ${what} ${proof.contracts[what]}`,
    `${what}Create`,
    () => exists(proof.contracts[what]),
    async () => {
      const operation = Operation.createCustomContract({
        address: Address.fromString(owner.publicKey()),
        wasmHash: hash,
        salt: saltFor(what),
      });
      return send((await simulate(operation)).tx);
    }
  );
}

// 3. An unmodified OpenZeppelin wallet
const signerScVal = ([verifier, key]) =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('External'), addr(verifier), xdr.ScVal.scvBytes(key)]);
await step(
  `Created the OpenZeppelin wallet ${wallet}`,
  'walletCreate',
  () => exists(wallet),
  async () => {
    const operation = Operation.createCustomContract({
      address: Address.fromString(owner.publicKey()),
      wasmHash: Buffer.from(ledger.OPENZEPPELIN_TESTNET.ACCOUNT_WASM_HASH, 'hex'),
      salt: saltFor('wallet'),
      constructorArgs: [xdr.ScVal.scvVec([signerScVal(ownerSigner)]), xdr.ScVal.scvMap([])],
    });
    return send((await simulate(operation)).tx);
  }
);

// 4. Some USDC, bought on Stellar's exchange
const { purchase, theft } = proof.transactions;
await step(
  `Bought ${USDC_AMOUNT} USDC`,
  'usdcBuy',
  async () => proof.transactions.usdcBuy || purchase || (await walletUsdc()) > 0n,
  async () => {
    const buy = [
      Operation.changeTrust({ asset: usdc }),
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: net.usdcCost,
        destination: owner.publicKey(),
        destAsset: usdc,
        destAmount: USDC_AMOUNT,
      }),
    ];
    return send(await build(buy));
  }
);
await step(
  `Put ${USDC_AMOUNT} USDC into the wallet`,
  'usdcDeposit',
  async () => purchase || (await walletUsdc()) > 0n,
  async () => {
    const operation = Operation.invokeContractFunction({
      contract: usdcContract,
      function: 'transfer',
      args: [addr(owner.publicKey()), addr(wallet), i128(Math.round(USDC_AMOUNT * XLM))],
    });
    return send((await simulate(operation)).tx);
  }
);

// 5. The owner lets the agent buy from one shop, within limits, and only together with the AI guard
const challenge = await fetch(net.shop);
const offer = sdk
  .decodeBase64Json(challenge.headers.get('payment-required'))
  .accepts.find(({ network, asset }) => network === net.x402 && asset === usdcContract);
if (!offer) throw new Error(`${net.shop} does not sell for USDC on Stellar ${name}`);
await step(
  `The owner allows "${LIMITS.purpose}" from the shop ${offer.payTo}`,
  'rule',
  async () => {
    const ruleKey = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('ContextRuleData'),
      xdr.ScVal.scvU32(AGENT_RULE),
    ]);
    return readEntry(ledger.dataKey(wallet, ruleKey));
  },
  async () => {
    const limits = sdk.limitsScVal({ merchants: [offer.payTo], ...LIMITS });
    const operation = await walletCall(
      {
        contract: wallet,
        function: 'add_context_rule',
        args: [
          xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('CallContract'), addr(usdcContract)]),
          xdr.ScVal.scvString('Veto402 agent'),
          xdr.ScVal.scvVoid(),
          xdr.ScVal.scvVec([
            signerScVal(agentSigner),
            signerScVal([proof.contracts.verifier, guardKey]),
          ]),
          scvSortedMap([new xdr.ScMapEntry({ key: addr(proof.contracts.policy), val: limits })]),
        ],
        contextRuleId: OWNER_RULE,
      },
      (digest) => [external(...ownerSigner, owner.sign(digest))]
    );
    return send((await simulate(operation)).tx);
  }
);

const signAll = (digest) => guard.signSigData(digest, sdk.DOMAIN_CONTEXTS.RISK_OK);

/** Sends a payment that the contract must refuse with `code`, and returns the failed transaction. */
async function sendRefused(payment, code) {
  const refusal = await simulate(payment).then(
    () => null,
    (err) => err
  );
  if (refusal?.contractCode !== code) throw refusal ?? new Error('The payment would have worked');
  // A refused call cannot say which storage it reads, so that comes from an allowed payment.
  const { sim } = await simulate(await transfer(offer.payTo, 1n, signAll));
  const tx = rpc.assembleTransaction(await build([payment]), sim).build();
  const before = await walletUsdc();
  const hash = await send(tx, 'FAILED');
  if ((await walletUsdc()) !== before) throw new Error('Money is missing from the wallet');
  proof.refusals = { ...proof.refusals, [code]: refusal.message };
  return hash;
}

// 6. The agent buys something. The shop's facilitator sends the payment and pays the network fee.
await step(
  'The agent bought from the x402 shop, after the AI guard compared the offer with that sentence',
  'purchase',
  () => purchase,
  async () => {
    const ai = new sdk.VetoGuardClient();
    const purpose = await readPurpose();
    const client = new sdk.VetoX402Client({
      guard: ai,
      network: net.x402,
      maxAmountStroops: LIMITS.perTxCap,
      signTransaction: async ({ intent, paymentRequired, payTo, amount }) => {
        const operation = await transfer(payTo, amount, async (txDigest) => {
          const request = { intent, payload: paymentRequired, purpose, txDigest, signer: guard };
          const { sigData, label } = await ai.coSignIfSafe(request);
          if (!sigData) throw new Error(`The AI guard refused the payment: ${label}`);
          return sigData;
        });
        const { tx } = await simulate(operation);
        console.log(`           network fee for the shop: ${ledger.facilitatorFee(tx)} stroops`);
        return tx.toXDR();
      },
    });
    const before = await walletUsdc();
    const result = await client.pay(net.shop, { intent: 'Buy the protected content for $0.01' });
    if (!result.ok) throw new Error(`The shop refused the payment: ${result.errorReason}`);
    // Not the shop's word, but what the ledger says.
    const hash = result.settlement.transaction;
    for (let i = 0; i < 30; i += 1) {
      const { status } = await srv.getTransaction(hash).catch(() => ({}));
      const paid = before - (await walletUsdc());
      if (status === 'SUCCESS' && paid === BigInt(offer.amount)) return hash;
      await sleep(2000);
    }
    throw new Error(`The shop says it was paid, but the ledger does not show ${txUrl(hash)}`);
  }
);

// 7. Someone has copied the agent's key and pays with it alone, even to the approved shop.
await step(
  "The agent's key alone tried to pay the approved shop, and the contract refused",
  'stolenKey',
  () => proof.transactions.stolenKey,
  async () => {
    const payment = await transfer(offer.payTo, BigInt(offer.amount));
    return sendRefused(payment, sdk.VETO_ERROR_CODES.MissingRiskCoSignature);
  }
);

// 8. The theft. The agent and the AI guard both sign, as if both had been fooled.
await step(
  'The same agent tried to steal the rest, and the contract refused',
  'theft',
  () => theft,
  async () => {
    const theft = await transfer(Keypair.random().publicKey(), await walletUsdc(), signAll);
    return sendRefused(theft, sdk.VETO_ERROR_CODES.MerchantNotAllowlisted);
  }
);

console.log(`
${Object.values(proof.refusals).join('\n')}
The wallet still has ${Number(await walletUsdc()) / XLM} USDC.
Network fees: ${proof.feesPaid / XLM} XLM. Left: ${(await ownerBalance()) / XLM} XLM.
Addresses and transactions: ${publicPath}`);
