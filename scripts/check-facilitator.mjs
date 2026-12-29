#!/usr/bin/env node
// Which spending rules of an OpenZeppelin smart account do x402 facilitators accept? Creates an
// account on Stellar Testnet, adds one rule per policy and lets the facilitators check a payment of
// 0.01 XLM under each. Nothing is paid. Needs `pnpm build` and takes about a minute.
import { randomBytes } from 'node:crypto';
import { ledger, newAccount, payment, sdk, stellar } from './lib/testnet.mjs';

const { xdr, scvSortedMap } = stellar;

/** OpenZeppelin gives anyone a key for Testnet, without an account. */
async function openZeppelinKey() {
  const res = await fetch('https://channels.openzeppelin.com/testnet/gen');
  const { apiKey } = await res.json();
  return apiKey;
}
/** The two that Stellar's documentation lists first, with the headers that they ask for. */
const FACILITATORS = {
  'x402.org': ['https://www.x402.org/facilitator', {}],
  OpenZeppelin: [
    'https://channels.openzeppelin.com/x402/testnet',
    { Authorization: `Bearer ${process.env.OPENZEPPELIN_KEY ?? (await openZeppelinKey())}` },
  ],
};
// OpenZeppelin's own policies, v0.8.0:
// https://github.com/stellar/smart-account-kit/blob/main/docs/deployments-stellar-accounts-0.8-2026-10-25.md
const SPENDING_LIMIT = 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5';
const THRESHOLD = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';

const u32 = (value) => xdr.ScVal.scvU32(value);
const struct = (fields) =>
  scvSortedMap(
    Object.entries(fields).map(
      ([name, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val })
    )
  );

const { keypair: owner } = await newAccount();
const salt = randomBytes(32);
const account = sdk.openAgentAccount({
  contractId: sdk.deriveContractId(owner.publicKey(), salt),
  seed: randomBytes(32).toString('hex'),
});
const agent = account.agentKeypair;
await Promise.all([
  sdk.createSmartAccount(owner, salt),
  ledger.fundWithFriendbot(account.contractId),
  ledger.fundWithFriendbot(agent.publicKey()),
]);
console.log(`OpenZeppelin account: ${account.contractId}`);

const guarded = sdk.guardRule({
  agentPublicKey: agent.publicKey(),
  guardPublicKey: Buffer.from(account.riskCommitment).toString('hex'),
  limits: { merchants: [sdk.DEMO_MERCHANT], perTxCap: '10000000', dailyCap: '50000000' },
});
const [agentSigner, guardSigner] = guarded.signers;
const spendingLimit = struct({
  spending_limit: ledger.i128('50000000'),
  period_ledgers: u32(17_280), // one day
});
const rules = [
  { name: 'Agent signs alone', signers: [agentSigner] },
  {
    name: 'Spending limit',
    signers: [agentSigner],
    policies: new Map([[SPENDING_LIMIT, spendingLimit]]),
  },
  {
    name: 'Threshold 2 of 2',
    signers: [agentSigner, guardSigner],
    policies: new Map([[THRESHOLD, struct({ threshold: u32(2) })]]),
  },
  guarded,
];
const ids = [];
for (const rule of rules) {
  const { contextType } = guarded;
  const { ruleId } = await sdk.submitAddRule(owner, account.contractId, { contextType, ...rule });
  ids.push(ruleId);
}

const accepted = {
  scheme: 'exact',
  network: 'stellar:testnet',
  asset: sdk.XLM_SAC,
  amount: '100000',
  payTo: sdk.DEMO_MERCHANT,
  maxTimeoutSeconds: 60,
  extra: { areFeesSponsored: true },
};

/** A payment signed by everyone that the rule asks for. */
async function sign({ signers }, contextRuleId) {
  const { asset, amount, payTo } = accepted;
  const terms = {
    vault: account.contractId,
    asset,
    amount,
    payTo,
    contextRuleId,
    accountVersion: '0.8',
    ...(await payment.newValidity(payment.paymentTtl(accepted.maxTimeoutSeconds), 'testnet')),
  };
  const digest = sdk.vaultPaymentDigest(terms);
  const [address, keyData] = agentSigner.values;
  const signatures = [
    { kind: 'External', address, verifierAddress: address, keyData, sigData: agent.sign(digest) },
  ];
  if (signers.includes(guardSigner)) {
    const sigData = account.riskSigner.signSigData(digest, sdk.DOMAIN_CONTEXTS.RISK_OK);
    signatures.push(payment.guardSignature(account, sigData));
  }
  const operation = payment.signedCallOp(payment.paymentCall(terms), signatures);
  return ledger.simulateTx(ledger.server('testnet'), agent, operation, true);
}

const signAll = () => Promise.all(rules.map((rule, i) => sign(rule, ids[i])));
// The first use of a contract also pays to keep its storage. Doing that first shows the usual fee.
const storage = (await signAll()).flatMap(ledger.expiringEntries);
const unique = new Map(storage.map((key) => [key.toXDR('base64'), key]));
await ledger.extendLifetime(ledger.server('testnet'), agent, [...unique.values()], 60);

async function verify(tx, [url, headers]) {
  const res = await fetch(`${url}/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      x402Version: 2,
      paymentPayload: { x402Version: 2, accepted, payload: { transaction: tx.toXDR() } },
      paymentRequirements: accepted,
    }),
  });
  const { isValid, invalidReason, invalidMessage, error } = await res.json();
  return isValid ? 'accepts' : `refuses: ${invalidMessage ?? invalidReason ?? error}`;
}

const signed = await signAll();
for (const [name, facilitator] of Object.entries(FACILITATORS)) {
  const answers = await Promise.all(signed.map((tx) => verify(tx, facilitator)));
  console.log(`\n${name}`);
  console.table(
    rules.map((rule, i) => ({
      'Rule for the agent': rule.name,
      'Fee in stroops': ledger.facilitatorFee(signed[i]),
      Answer: answers[i],
    }))
  );
}
