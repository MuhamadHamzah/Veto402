#!/usr/bin/env node
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const requireFromSdk = createRequire(resolve(REPO_ROOT, 'packages/sdk/package.json'));
const stellar = requireFromSdk('@stellar/stellar-sdk');
const {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  XdrLargeInt,
  rpc,
  scValToNative,
  scvSortedMap,
  xdr,
} = stellar;

const sdkModule = await import(
  pathToFileURL(resolve(REPO_ROOT, 'packages/sdk/dist/index.js')).href
);
const {
  DOMAIN_CONTEXTS,
  MldsaSigner,
  VetoPolicyClient,
  buildAuthPayload,
  computeOzAuthDigest,
  encodeMuxedAddress,
} = sdkModule;

const RPC_URL = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = process.env.NEXT_PUBLIC_HORIZON_URL || 'https://horizon-testnet.stellar.org';
const FRIENDBOT_URL = process.env.NEXT_PUBLIC_FRIENDBOT_URL || 'https://friendbot.stellar.org';
const NETWORK_PASSPHRASE =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const XLM_SAC = Asset.native().contractId(NETWORK_PASSPHRASE);
const STELLAR_DIR = resolve(REPO_ROOT, '.stellar');
const KEYS_PATH = resolve(STELLAR_DIR, 'testnet-keys.json');
const DEPLOYMENT_PATH = resolve(STELLAR_DIR, 'testnet-deployment.json');

const FRESH = process.argv.includes('--fresh');

function sha256(buf) {
  return new Uint8Array(createHash('sha256').update(buf).digest());
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function generateUncompressedP256PublicKey() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const out = new Uint8Array(65);
  out[0] = 0x04;
  out.set(x, 1 + (32 - x.length));
  out.set(y, 33 + (32 - y.length));
  return out;
}

async function ensureFriendbotFunded(publicKey) {
  try {
    const check = await fetch(`${HORIZON_URL}/accounts/${publicKey}`);
    if (check.ok) return;
  } catch {
    // proceed to friendbot
  }

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
    if (res.ok) return;
    const text = await res.text().catch(() => '');
    if (text.includes('createAccountAlreadyExist')) return;
    if (attempt === 5) {
      throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status} ${text}`);
    }
    await sleep(1500 * attempt);
  }
}

async function waitForTx(server, hash, expectStatus = 'SUCCESS') {
  for (let i = 0; i < 40; i += 1) {
    const tx = await server.getTransaction(hash);
    if (tx.status !== 'NOT_FOUND') {
      if (expectStatus && tx.status !== expectStatus) {
        throw new Error(
          `Transaction ${hash} resolved with status=${tx.status} (expected ${expectStatus})`
        );
      }
      return tx;
    }
    await sleep(1500);
  }
  throw new Error(`Timed out waiting for transaction ${hash}`);
}

async function submitOp(server, sourceKp, op, extraSigners = []) {
  const account = await server.getAccount(sourceKp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: '1000000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();

  const hasAuth = Array.isArray(op?.auth) && op.auth.length > 0;
  const sim = hasAuth
    ? await server.simulateTransaction(tx, undefined, 'enforce')
    : await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation error: ${sim.error}`);
  }
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(sourceKp, ...extraSigners);

  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    throw new Error(`sendTransaction ERROR: ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const finalTx = await waitForTx(server, sent.hash, 'SUCCESS');
  return { hash: sent.hash, sim, tx: finalTx };
}

async function simulateRead(server, sourcePublicKey, op) {
  const account = await server.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Read simulation error: ${sim.error}`);
  }
  return sim.result?.retval;
}

function buildPolicyScVal({
  perTxCap,
  dailyCap,
  minLedgerCooldown,
  minSecCooldown,
  allowlist,
  requireRiskCosig,
}) {
  return scvSortedMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('allowlist'),
      val: xdr.ScVal.scvVec(allowlist.map((a) => Address.fromString(a).toScVal())),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('daily_cap'),
      val: new XdrLargeInt('i128', dailyCap).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('min_ledger_cooldown'),
      val: xdr.ScVal.scvU32(minLedgerCooldown),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('min_sec_cooldown'),
      val: xdr.ScVal.scvU64(BigInt(minSecCooldown)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('per_tx_cap'),
      val: new XdrLargeInt('i128', perTxCap).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('require_risk_cosig'),
      val: xdr.ScVal.scvBool(requireRiskCosig),
    }),
  ]);
}

function buildSignedVaultAuthEntry({
  vaultId,
  merchantId,
  amount,
  nonce,
  expirationLedger,
  agentKp,
  verifierId,
  riskSigner,
  includeRiskCosig,
}) {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(XLM_SAC).toScAddress(),
        functionName: 'transfer',
        args: [
          Address.fromString(vaultId).toScVal(),
          Address.fromString(merchantId).toScVal(),
          new XdrLargeInt('i128', amount).toScVal(),
        ],
      })
    ),
    subInvocations: [],
  });

  const networkId = sha256(NETWORK_PASSPHRASE);
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: Buffer.from(networkId),
      nonce,
      signatureExpirationLedger: expirationLedger,
      invocation,
    })
  );
  const sigPayload = sha256(preimage.toXDR());
  const contextRuleIds = [0];
  const authDigest = computeOzAuthDigest({
    account: vaultId,
    signaturePayload: sigPayload,
    contextRuleIds,
  });

  const edSig = new Uint8Array(agentKp.sign(Buffer.from(authDigest)));
  const signers = [
    {
      kind: 'Delegated',
      address: agentKp.publicKey(),
      sigData: edSig,
    },
  ];
  if (includeRiskCosig) {
    const riskSigData = riskSigner.signSigData(authDigest, DOMAIN_CONTEXTS.RISK_OK);
    signers.push({
      kind: 'External',
      address: verifierId,
      verifierAddress: verifierId,
      keyData: riskSigner.getCommitment(),
      sigData: riskSigData,
    });
  }

  const payload = buildAuthPayload({
    digest: authDigest,
    contextRuleIds,
    signers,
  });
  const sigScVal = xdr.ScVal.fromXDR(payload.xdr, 'base64');

  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(vaultId).toScAddress(),
        nonce,
        signatureExpirationLedger: expirationLedger,
        signature: sigScVal,
      })
    ),
    rootInvocation: invocation,
  });
}

async function verifyExistingDeployment(server) {
  if (!existsSync(DEPLOYMENT_PATH)) return null;
  const dep = JSON.parse(readFileSync(DEPLOYMENT_PATH, 'utf8'));
  const requiredContracts = [dep.contracts?.verifierId, dep.contracts?.factoryId, dep.contracts?.vaultId];
  const requiredTxs = [
    [dep.transactions?.fleetDeployTx, 'SUCCESS'],
    [dep.transactions?.fleetUpgradeTx, 'SUCCESS'],
    [dep.transactions?.subBudgetTx, 'SUCCESS'],
    [dep.transactions?.approvedX402Tx, 'SUCCESS'],
    [dep.transactions?.rogueRejectTx, 'FAILED'],
    [dep.transactions?.killSwitchTx, 'SUCCESS'],
  ];
  if (requiredContracts.some((c) => !c || !StrKey.isValidContract(c))) return null;
  if (requiredTxs.some(([h]) => !h || !/^[0-9a-f]{64}$/i.test(h))) return null;

  for (const cid of requiredContracts) {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(cid).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    );
    const res = await server.getLedgerEntries(key);
    if (!res.entries || res.entries.length === 0) return null;
  }
  for (const [hash, status] of requiredTxs) {
    const tx = await server.getTransaction(hash);
    if (tx.status !== status) return null;
  }
  return dep;
}

async function main() {
  mkdirSync(STELLAR_DIR, { recursive: true });
  const server = new rpc.Server(RPC_URL);

  if (!FRESH) {
    const existing = await verifyExistingDeployment(server);
    if (existing) {
      console.log('Existing live Stellar Testnet deployment verified cleanly.');
      console.log(JSON.stringify(existing, null, 2));
      return;
    }
  }

  let keysData;
  if (!FRESH && existsSync(KEYS_PATH)) {
    keysData = JSON.parse(readFileSync(KEYS_PATH, 'utf8'));
  } else {
    const admin = Keypair.random();
    const deployer = Keypair.random();
    const aiAgent = Keypair.random();
    const subAgent = Keypair.random();
    const merchant = Keypair.random();
    const rogueMerchant = Keypair.random();
    const pqSweepTarget = Keypair.random();
    const ownerSigner = MldsaSigner.generate('ML-DSA-65');
    const riskSigner = MldsaSigner.generate('ML-DSA-44');
    const passkeyPk = generateUncompressedP256PublicKey();

    keysData = {
      network: 'stellar:testnet',
      admin: { publicKey: admin.publicKey(), secret: admin.secret() },
      deployer: { publicKey: deployer.publicKey(), secret: deployer.secret() },
      aiAgent: { publicKey: aiAgent.publicKey(), secret: aiAgent.secret() },
      subAgent: { publicKey: subAgent.publicKey(), secret: subAgent.secret() },
      merchant: { publicKey: merchant.publicKey(), secret: merchant.secret() },
      rogueMerchant: { publicKey: rogueMerchant.publicKey(), secret: rogueMerchant.secret() },
      pqSweepTarget: { publicKey: pqSweepTarget.publicKey(), secret: pqSweepTarget.secret() },
      ownerPq65: {
        publicKeyHex: Buffer.from(ownerSigner.publicKey).toString('hex'),
        secretKeyHex: Buffer.from(ownerSigner.secretKey).toString('hex'),
        commitmentHex: Buffer.from(ownerSigner.getCommitment()).toString('hex'),
      },
      riskPq44: {
        publicKeyHex: Buffer.from(riskSigner.publicKey).toString('hex'),
        secretKeyHex: Buffer.from(riskSigner.secretKey).toString('hex'),
        commitmentHex: Buffer.from(riskSigner.getCommitment()).toString('hex'),
      },
      passkeyPkHex: Buffer.from(passkeyPk).toString('hex'),
    };
    writeFileSync(KEYS_PATH, JSON.stringify(keysData, null, 2), { mode: 0o600 });
  }

  const adminKp = Keypair.fromSecret(keysData.admin.secret);
  const deployerKp = Keypair.fromSecret(keysData.deployer.secret);
  const aiAgentKp = Keypair.fromSecret(keysData.aiAgent.secret);
  const subAgentKp = Keypair.fromSecret(keysData.subAgent.secret);
  const merchantKp = Keypair.fromSecret(keysData.merchant.secret);
  const rogueMerchantKp = Keypair.fromSecret(keysData.rogueMerchant.secret);
  const pqSweepTargetKp = Keypair.fromSecret(keysData.pqSweepTarget.secret);

  const ownerSigner = new MldsaSigner('ML-DSA-65', {
    publicKey: new Uint8Array(Buffer.from(keysData.ownerPq65.publicKeyHex, 'hex')),
    secretKey: new Uint8Array(Buffer.from(keysData.ownerPq65.secretKeyHex, 'hex')),
  });
  const riskSigner = new MldsaSigner('ML-DSA-44', {
    publicKey: new Uint8Array(Buffer.from(keysData.riskPq44.publicKeyHex, 'hex')),
    secretKey: new Uint8Array(Buffer.from(keysData.riskPq44.secretKeyHex, 'hex')),
  });
  const passkeyPk = new Uint8Array(Buffer.from(keysData.passkeyPkHex, 'hex'));

  console.log('1. Funding ephemeral Testnet accounts via Friendbot...');
  for (const kp of [
    adminKp,
    deployerKp,
    aiAgentKp,
    subAgentKp,
    merchantKp,
    rogueMerchantKp,
    pqSweepTargetKp,
  ]) {
    await ensureFriendbotFunded(kp.publicKey());
  }

  const wasmDir = resolve(REPO_ROOT, 'target/wasm32v1-none/release');
  const verifierWasm = readFileSync(resolve(wasmDir, 'veto_mldsa_verifier.wasm'));
  const v1Wasm = readFileSync(resolve(wasmDir, 'veto_vault.wasm'));
  const v2Wasm = readFileSync(resolve(wasmDir, 'veto_vault_v2.wasm'));
  const factoryWasm = readFileSync(resolve(wasmDir, 'veto_fleet_factory.wasm'));

  const verifierWasmHash = sha256(verifierWasm);
  const v1WasmHash = sha256(v1Wasm);
  const v2WasmHash = sha256(v2Wasm);
  const factoryWasmHash = sha256(factoryWasm);

  console.log('2. Uploading Wasm artifacts to Stellar Testnet...');
  await submitOp(server, deployerKp, Operation.uploadContractWasm({ wasm: verifierWasm }));
  await submitOp(server, deployerKp, Operation.uploadContractWasm({ wasm: v1Wasm }));
  await submitOp(server, deployerKp, Operation.uploadContractWasm({ wasm: v2Wasm }));
  await submitOp(server, deployerKp, Operation.uploadContractWasm({ wasm: factoryWasm }));

  console.log('3. Deploying veto-mldsa-verifier and veto-fleet-factory...');
  const verifierDeployRes = await submitOp(
    server,
    deployerKp,
    Operation.createCustomContract({
      address: Address.fromString(deployerKp.publicKey()),
      wasmHash: verifierWasmHash,
      salt: randomBytes(32),
    })
  );
  const verifierId = scValToNative(verifierDeployRes.sim.result.retval);

  const factoryDeployRes = await submitOp(
    server,
    deployerKp,
    Operation.createCustomContract({
      address: Address.fromString(deployerKp.publicKey()),
      wasmHash: factoryWasmHash,
      salt: randomBytes(32),
    })
  );
  const factoryId = scValToNative(factoryDeployRes.sim.result.retval);

  const tag = 'veto-vault';
  await submitOp(
    server,
    adminKp,
    Operation.invokeContractFunction({
      contract: factoryId,
      function: 'init',
      args: [
        Address.fromString(adminKp.publicKey()).toScVal(),
        xdr.ScVal.scvString(tag),
        xdr.ScVal.scvBytes(v1WasmHash),
      ],
    })
  );
  console.log(`   VERIFIER_ID = ${verifierId}`);
  console.log(`   FACTORY_ID  = ${factoryId}`);

  console.log('4. CAP-85 Fleet Deploy (VAULT_1 & VAULT_2)...');
  const policyScVal = buildPolicyScVal({
    perTxCap: 50_000_000n,
    dailyCap: 200_000_000n,
    minLedgerCooldown: 1,
    minSecCooldown: 0,
    allowlist: [merchantKp.publicKey()],
    requireRiskCosig: true,
  });

  const deployVault1 = await submitOp(
    server,
    deployerKp,
    Operation.invokeContractFunction({
      contract: factoryId,
      function: 'deploy_and_init_vault',
      args: [
        Address.fromString(deployerKp.publicKey()).toScVal(),
        xdr.ScVal.scvBytes(randomBytes(32)),
        xdr.ScVal.scvString(tag),
        xdr.ScVal.scvBytes(ownerSigner.getCommitment()),
        Address.fromString(aiAgentKp.publicKey()).toScVal(),
        xdr.ScVal.scvBytes(riskSigner.getCommitment()),
        xdr.ScVal.scvBytes(passkeyPk),
        Address.fromString(verifierId).toScVal(),
        policyScVal,
      ],
    })
  );
  const vaultId = scValToNative(deployVault1.sim.result.retval);
  const fleetDeployTx = deployVault1.hash;

  const deployVault2 = await submitOp(
    server,
    deployerKp,
    Operation.invokeContractFunction({
      contract: factoryId,
      function: 'deploy_and_init_vault',
      args: [
        Address.fromString(deployerKp.publicKey()).toScVal(),
        xdr.ScVal.scvBytes(randomBytes(32)),
        xdr.ScVal.scvString(tag),
        xdr.ScVal.scvBytes(ownerSigner.getCommitment()),
        Address.fromString(aiAgentKp.publicKey()).toScVal(),
        xdr.ScVal.scvBytes(riskSigner.getCommitment()),
        xdr.ScVal.scvBytes(passkeyPk),
        Address.fromString(verifierId).toScVal(),
        policyScVal,
      ],
    })
  );
  const vault2Id = scValToNative(deployVault2.sim.result.retval);

  const v1Ver = scValToNative(
    await simulateRead(
      server,
      deployerKp.publicKey(),
      Operation.invokeContractFunction({ contract: vaultId, function: 'version', args: [] })
    )
  );
  if (Number(v1Ver) !== 1) throw new Error(`Expected v1 version() === 1, got ${v1Ver}`);

  // Fund VAULT_1 with 50 XLM via Native XLM SAC
  await submitOp(
    server,
    deployerKp,
    Operation.invokeContractFunction({
      contract: XLM_SAC,
      function: 'transfer',
      args: [
        Address.fromString(deployerKp.publicKey()).toScVal(),
        Address.fromString(vaultId).toScVal(),
        new XdrLargeInt('i128', 500_000_000n).toScVal(),
      ],
    })
  );
  console.log(`   VAULT_1     = ${vaultId} (version=${v1Ver})`);
  console.log(`   VAULT_2     = ${vault2Id}`);
  console.log(`   fleetDeployTx = ${fleetDeployTx}`);

  console.log('5. CAP-84 W... Muxed Sub-Budget (configure + deposit + spend)...');
  const subId = 101n;
  const cfgDigestVal = await simulateRead(
    server,
    deployerKp.publicKey(),
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'get_sub_budget_config_digest',
      args: [
        xdr.ScVal.scvU64(xdr.Uint64.fromString(subId.toString())),
        Address.fromString(subAgentKp.publicKey()).toScVal(),
        Address.fromString(XLM_SAC).toScVal(),
        new XdrLargeInt('i128', 100_000_000n).toScVal(),
        xdr.ScVal.scvBool(true),
      ],
    })
  );
  const cfgSig = ownerSigner.signSigData(
    new Uint8Array(scValToNative(cfgDigestVal)),
    DOMAIN_CONTEXTS.POLICY_UPDATE
  );
  await submitOp(
    server,
    deployerKp,
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'configure_sub_budget',
      args: [
        xdr.ScVal.scvU64(xdr.Uint64.fromString(subId.toString())),
        Address.fromString(subAgentKp.publicKey()).toScVal(),
        Address.fromString(XLM_SAC).toScVal(),
        new XdrLargeInt('i128', 100_000_000n).toScVal(),
        xdr.ScVal.scvBool(true),
        xdr.ScVal.scvBytes(cfgSig),
      ],
    })
  );

  const wMuxed = encodeMuxedAddress(vaultId, subId);
  const subDepositRes = await submitOp(
    server,
    deployerKp,
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'deposit_sub_budget',
      args: [
        Address.fromString(deployerKp.publicKey()).toScVal(),
        Address.fromString(wMuxed).toScVal(),
        Address.fromString(XLM_SAC).toScVal(),
        new XdrLargeInt('i128', 50_000_000n).toScVal(),
      ],
    })
  );

  const spendDigestVal = await simulateRead(
    server,
    subAgentKp.publicKey(),
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'get_sub_budget_spend_digest',
      args: [
        xdr.ScVal.scvU64(xdr.Uint64.fromString(subId.toString())),
        Address.fromString(XLM_SAC).toScVal(),
        Address.fromString(merchantKp.publicKey()).toScVal(),
        new XdrLargeInt('i128', 10_000_000n).toScVal(),
      ],
    })
  );
  const spendSig = riskSigner.signSigData(
    new Uint8Array(scValToNative(spendDigestVal)),
    DOMAIN_CONTEXTS.RISK_OK
  );
  const subSpendRes = await submitOp(
    server,
    subAgentKp,
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'spend_sub_budget',
      args: [
        xdr.ScVal.scvU64(xdr.Uint64.fromString(subId.toString())),
        Address.fromString(XLM_SAC).toScVal(),
        Address.fromString(merchantKp.publicKey()).toScVal(),
        new XdrLargeInt('i128', 10_000_000n).toScVal(),
        xdr.ScVal.scvBytes(spendSig),
      ],
    })
  );
  const subBudgetTx = subSpendRes.hash;
  console.log(`   W... Muxed  = ${wMuxed}`);
  console.log(`   subDepositTx = ${subDepositRes.hash}`);
  console.log(`   subBudgetTx  = ${subBudgetTx}`);

  console.log('6. Approved x402 Payment TX (VAULT_1.__check_auth + ML-DSA-44 co-sig)...');
  const transferAmount = 1_000_000n;
  const buildX402TransferOp = (auth) =>
    Operation.invokeContractFunction({
      contract: XLM_SAC,
      function: 'transfer',
      args: [
        Address.fromString(vaultId).toScVal(),
        Address.fromString(merchantKp.publicKey()).toScVal(),
        new XdrLargeInt('i128', transferAmount).toScVal(),
      ],
      ...(auth ? { auth } : {}),
    });

  const makeNonce = () => {
    const b = randomBytes(8);
    b[0] &= 0x7f;
    return xdr.Int64.fromString(b.readBigInt64BE().toString());
  };

  // Wait one ledger after spend_sub_budget so minLedgerCooldown=1 is satisfied
  await sleep(6000);
  const latest1 = await server.getLatestLedger();
  const signedAuth1 = buildSignedVaultAuthEntry({
    vaultId,
    merchantId: merchantKp.publicKey(),
    amount: transferAmount,
    nonce: makeNonce(),
    expirationLedger: latest1.sequence + 200,
    agentKp: aiAgentKp,
    verifierId,
    riskSigner,
    includeRiskCosig: true,
  });

  // Simulate with full ML-DSA-44 AuthPayload and submit
  const approvedRes = await submitOp(server, aiAgentKp, buildX402TransferOp([signedAuth1]));
  const approvedX402Tx = approvedRes.hash;
  console.log(`   approvedX402Tx = ${approvedX402Tx}`);

  console.log('7. Bypassed Rogue Tx Reject (On-Chain Soroban FAILED proof)...');
  // Wait one ledger so minLedgerCooldown=1 is satisfied and the rejection specifically proves MissingRiskCoSignature (#4109)
  await sleep(6000);
  const latest2 = await server.getLatestLedger();
  const badNonce = makeNonce();
  const badExp = latest2.sequence + 200;
  const fullAuthForFootprint = buildSignedVaultAuthEntry({
    vaultId,
    merchantId: merchantKp.publicKey(),
    amount: transferAmount,
    nonce: badNonce,
    expirationLedger: badExp,
    agentKp: aiAgentKp,
    verifierId,
    riskSigner,
    includeRiskCosig: true,
  });
  const accForFootprint = await server.getAccount(aiAgentKp.publicKey());
  const txForFootprint = new TransactionBuilder(accForFootprint, {
    fee: '1500000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(buildX402TransferOp([fullAuthForFootprint]))
    .setTimeout(120)
    .build();
  const simBadFootprint = await server.simulateTransaction(txForFootprint);
  if (rpc.Api.isSimulationError(simBadFootprint)) {
    throw new Error(`Footprint sim error: ${simBadFootprint.error}`);
  }

  // Strip ML-DSA-44 risk co-signature while keeping identical nonce + valid footprint
  const strippedAuth = buildSignedVaultAuthEntry({
    vaultId,
    merchantId: merchantKp.publicKey(),
    amount: transferAmount,
    nonce: badNonce,
    expirationLedger: badExp,
    agentKp: aiAgentKp,
    verifierId,
    riskSigner,
    includeRiskCosig: false,
  });
  const accForBadSubmit = await server.getAccount(aiAgentKp.publicKey());
  const rawBadTx = new TransactionBuilder(accForBadSubmit, {
    fee: '1500000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(buildX402TransferOp([strippedAuth]))
    .setTimeout(120)
    .build();
  const assembledBadTx = rpc.assembleTransaction(rawBadTx, simBadFootprint).build();
  assembledBadTx.sign(aiAgentKp);
  const sentBad = await server.sendTransaction(assembledBadTx);
  if (sentBad.status === 'ERROR') {
    throw new Error(`Bypassed rogue tx rejected at preflight instead of on-chain: ${JSON.stringify(sentBad)}`);
  }
  await waitForTx(server, sentBad.hash, 'FAILED');
  const rogueRejectTx = sentBad.hash;
  console.log(`   rogueRejectTx = ${rogueRejectTx} (status=FAILED on-chain)`);

  console.log('8. CAP-85 1-Tx Fleet Upgrade (v1 -> v2)...');
  const upgradeRes = await submitOp(
    server,
    adminKp,
    Operation.invokeContractFunction({
      contract: factoryId,
      function: 'upgrade_fleet',
      args: [
        Address.fromString(adminKp.publicKey()).toScVal(),
        xdr.ScVal.scvString(tag),
        xdr.ScVal.scvBytes(v2WasmHash),
      ],
    })
  );
  const fleetUpgradeTx = upgradeRes.hash;

  const v2Ver1 = scValToNative(
    await simulateRead(
      server,
      deployerKp.publicKey(),
      Operation.invokeContractFunction({ contract: vaultId, function: 'version', args: [] })
    )
  );
  const v2Ver2 = scValToNative(
    await simulateRead(
      server,
      deployerKp.publicKey(),
      Operation.invokeContractFunction({ contract: vault2Id, function: 'version', args: [] })
    )
  );
  const preservedSub = scValToNative(
    await simulateRead(
      server,
      deployerKp.publicKey(),
      Operation.invokeContractFunction({
        contract: vaultId,
        function: 'get_sub_budget',
        args: [xdr.ScVal.scvU64(xdr.Uint64.fromString(subId.toString()))],
      })
    )
  );
  if (Number(v2Ver1) !== 2 || Number(v2Ver2) !== 2) {
    throw new Error(`Expected v2 version() === 2 on both vaults, got ${v2Ver1}, ${v2Ver2}`);
  }
  console.log(`   fleetUpgradeTx = ${fleetUpgradeTx} (v1->v2 verified on ${vaultId} & ${vault2Id})`);

  console.log('9. Tier 2 ML-DSA-65 Quantum Kill-Switch (veto402:killswitch:v1)...');
  const ksDigestVal = await simulateRead(
    server,
    deployerKp.publicKey(),
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'get_kill_switch_digest',
      args: [
        Address.fromString(pqSweepTargetKp.publicKey()).toScVal(),
        Address.fromString(XLM_SAC).toScVal(),
      ],
    })
  );
  const ksSig = ownerSigner.signSigData(
    new Uint8Array(scValToNative(ksDigestVal)),
    DOMAIN_CONTEXTS.KILLSWITCH
  );
  const ksRes = await submitOp(
    server,
    deployerKp,
    Operation.invokeContractFunction({
      contract: vaultId,
      function: 'trigger_kill_switch',
      args: [
        Address.fromString(pqSweepTargetKp.publicKey()).toScVal(),
        Address.fromString(XLM_SAC).toScVal(),
        xdr.ScVal.scvBytes(ksSig),
      ],
    })
  );
  const killSwitchTx = ksRes.hash;

  const postState = scValToNative(
    await simulateRead(
      server,
      deployerKp.publicKey(),
      Operation.invokeContractFunction({ contract: vaultId, function: 'get_state', args: [] })
    )
  );
  const postBal = scValToNative(
    await simulateRead(
      server,
      deployerKp.publicKey(),
      Operation.invokeContractFunction({
        contract: XLM_SAC,
        function: 'balance',
        args: [Address.fromString(vaultId).toScVal()],
      })
    )
  );
  if (!postState.quantum_lockdown || BigInt(postBal) !== 0n) {
    throw new Error(
      `Kill-switch post-state mismatch: quantum_lockdown=${postState.quantum_lockdown}, bal=${postBal}`
    );
  }
  console.log(`   killSwitchTx   = ${killSwitchTx} (quantum_lockdown=true, swept balance=0)`);

  const deployment = {
    network: 'stellar:testnet',
    rpcUrl: RPC_URL,
    xlmSac: XLM_SAC,
    wasmSha256: {
      veto_mldsa_verifier: Buffer.from(verifierWasmHash).toString('hex'),
      veto_vault: Buffer.from(v1WasmHash).toString('hex'),
      veto_vault_v2: Buffer.from(v2WasmHash).toString('hex'),
      veto_fleet_factory: Buffer.from(factoryWasmHash).toString('hex'),
    },
    contracts: {
      verifierId,
      factoryId,
      vaultId,
      vault2Id,
    },
    muxedSubBudgetAddress: wMuxed,
    transactions: {
      fleetDeployTx,
      fleetUpgradeTx,
      subBudgetDepositTx: subDepositRes.hash,
      subBudgetTx,
      approvedX402Tx,
      rogueRejectTx,
      killSwitchTx,
    },
    verifiedPostChecks: {
      v1VersionBeforeUpgrade: Number(v1Ver),
      v2VersionVault1: Number(v2Ver1),
      v2VersionVault2: Number(v2Ver2),
      preservedSubBudgetSpent: String(preservedSub?.spent ?? ''),
      quantumLockdownAfterKillSwitch: Boolean(postState.quantum_lockdown),
      vaultBalanceAfterKillSwitch: String(postBal),
    },
    timestampUtc: new Date().toISOString(),
  };

  writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment, null, 2));
  console.log('\nDeployment and all 6 Testnet proof transactions recorded to .stellar/testnet-deployment.json');
}

main().catch((err) => {
  console.error('Testnet deployment failed:', err);
  process.exit(1);
});
