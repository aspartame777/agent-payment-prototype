const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("ethers");
const { createPolicyEngine, PolicyError } = require("./policy");
const { createVaspPair } = require("./travel-rule");
const { AuditLog } = require("./audit");
const { StateStore } = require("./state-store");
const { TEST_ACCOUNT_DEFINITIONS } = require("./test-accounts");

const PORT = Number(process.env.PORT || 3000);
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8545";
const STATE_PATH = process.env.STATE_PATH || path.join(__dirname, "..", "data", "prototype-state.json");
const deploymentPath = path.join(__dirname, "..", "deployments.json");
if (!fs.existsSync(deploymentPath)) throw new Error("Missing deployments.json. Run the local chain and npm run deploy first.");
const deployments = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));

const provider = new ethers.JsonRpcProvider(RPC_URL);
const agent = provider.getSigner(2);
const stateStore = new StateStore(STATE_PATH);
const persistedState = stateStore.get();
let testAccounts = null;
let principals = [];
let recipients = [];
let principalPolicyConfigs = {};
let policy;
const vasp = createVaspPair({
  seenMessageIds: persistedState.seenMessageIds,
  onSeenMessageIdsChange: (seenMessageIds) => stateStore.update((state) => { state.seenMessageIds = seenMessageIds; })
});
const audit = new AuditLog(persistedState.auditEvents, (events) => {
  stateStore.update((state) => { state.auditEvents = events; });
});
const results = new Map();
let authorizations = new Map();
const publicDir = path.join(__dirname, "..", "public");

const TOKEN_ABI = ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"];
const REGISTRY_ABI = [
  "function payAndRecord(bytes32,address,address,address,uint256,bytes32,bytes32)",
  "function payments(bytes32) view returns (address principal,address agent,address recipient,address token,uint256 amount,bytes32 travelRuleHash,bytes32 authorizationIdHash,uint64 timestamp)",
  "event PaymentRecorded(bytes32 indexed paymentId,address indexed principal,address indexed recipient,address agent,address token,uint256 amount,bytes32 travelRuleHash,bytes32 authorizationIdHash)"
];
const token = new ethers.Contract(deployments.token, TOKEN_ABI, provider);
const registry = new ethers.Contract(deployments.paymentRegistry, REGISTRY_ABI, provider);

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.length > 16_384) throw Object.assign(new Error("Request body too large"), { status: 413 });
  try { return JSON.parse(raw || "{}"); }
  catch { throw Object.assign(new Error("Invalid JSON body"), { status: 400 }); }
}

function respond(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" });
  response.end(JSON.stringify(body));
}

function saveAuthorizationState() {
  stateStore.update((state) => {
    state.authorizations = Object.fromEntries(authorizations);
  });
}

function savePaymentRequest(key, paymentRequest) {
  stateStore.update((state) => {
    state.paymentRequests[key] = paymentRequest;
  });
}

function paymentRequestFingerprint({ amount, principalIndex, recipientIndex }) {
  return JSON.stringify({ amount: String(amount), principalIndex, recipientIndex });
}

async function reconcilePaymentRequest(paymentRequest) {
  const record = await registry.payments(paymentRequest.paymentId);
  if (record.timestamp === 0n) {
    if (paymentRequest.transactionHash) {
      const receipt = await provider.getTransactionReceipt(paymentRequest.transactionHash);
      if (receipt?.status === 0) {
        releasePersistedReservation(paymentRequest);
        paymentRequest.status = "REJECTED";
        paymentRequest.httpStatus = 400;
        paymentRequest.error = { paymentId: paymentRequest.paymentIdText, error: "CHAIN_TRANSACTION_FAILED", message: "The submitted chain transaction failed" };
        paymentRequest.updatedAt = new Date().toISOString();
        savePaymentRequest(paymentRequest.idempotencyKey, paymentRequest);
        audit.append(paymentRequest.paymentIdText, "REJECTED", paymentRequest.error);
      }
    }
    return null;
  }
  const events = await registry.queryFilter(registry.filters.PaymentRecorded(paymentRequest.paymentId));
  const event = events.at(-1);
  if (!event) return null;
  const result = {
    paymentId: paymentRequest.paymentIdText,
    transactionHash: event.transactionHash,
    travelRuleHash: record.travelRuleHash,
    messageId: paymentRequest.messageId || null,
    principal: record.principal,
    recipient: record.recipient,
    status: "CONFIRMED"
  };
  paymentRequest.status = "CONFIRMED";
  paymentRequest.result = result;
  paymentRequest.reservationActive = false;
  paymentRequest.transactionHash = event.transactionHash;
  paymentRequest.updatedAt = new Date().toISOString();
  savePaymentRequest(paymentRequest.idempotencyKey, paymentRequest);
  if (!audit.forPayment(paymentRequest.paymentIdText).some((item) => item.type === "CONFIRMED")) {
    audit.append(paymentRequest.paymentIdText, "CONFIRMED", { txHash: event.transactionHash, recovered: true });
  }
  results.set(paymentRequest.paymentIdText, result);
  return result;
}

function releasePersistedReservation(paymentRequest) {
  if (!paymentRequest.reservationActive) return;
  const principal = principals.find((account) => account.index === paymentRequest.principalIndex);
  const day = paymentRequest.reservationDay;
  if (principal && day) {
    const key = `${principal.address.toLowerCase()}:${day}`;
    stateStore.update((state) => {
      state.spentByDay[key] = Math.max(0, Number(state.spentByDay[key] || 0) - paymentRequest.amount);
    });
  }
  paymentRequest.reservationActive = false;
}

function recoverInterruptedRequests() {
  let changed = false;
  for (const paymentRequest of Object.values(persistedState.paymentRequests)) {
    if (paymentRequest.status !== "PROCESSING" || paymentRequest.transactionHash) continue;
    paymentRequest.status = "UNKNOWN";
    paymentRequest.error = { paymentId: paymentRequest.paymentIdText, error: "SUBMISSION_STATUS_UNKNOWN", message: "The node may have received the transaction before the API restarted. Keep the idempotency key and reconcile this request before attempting another payment." };
    paymentRequest.updatedAt = new Date().toISOString();
    changed = true;
  }
  if (changed) {
    stateStore.update((state) => {
      state.paymentRequests = persistedState.paymentRequests;
    });
  }
}

function sendStatic(response, pathname) {
  const files = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/index.html": ["index.html", "text/html; charset=utf-8"],
    "/app.css": ["app.css", "text/css; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"]
  };
  const file = files[pathname];
  if (!file) return false;
  const [name, contentType] = file;
  response.writeHead(200, { "content-type": contentType, "cache-control": "no-store" });
  response.end(fs.readFileSync(path.join(publicDir, name)));
  return true;
}

async function chainOverview() {
  const [network, blockNumber, agentAddress, accounts] = await Promise.all([
    provider.getNetwork(),
    provider.getBlockNumber(),
    agent.then((signer) => signer.getAddress()),
    Promise.all(testAccounts.map(async (account) => ({
      ...account,
      balance: ethers.formatUnits(await token.balanceOf(account.address), 6)
    })))
  ]);
  const defaultPrincipal = accounts.find((account) => account.index === 1) || accounts.find((account) => account.roles.includes("PRINCIPAL"));
  const defaultRecipient = accounts.find((account) => account.index === 3) || accounts.find((account) => account.roles.includes("RECIPIENT"));
  return {
    chainId: Number(network.chainId),
    blockNumber,
    token: deployments.token,
    registry: deployments.paymentRegistry,
    authorizedAgent: deployments.authorizedAgent || agentAddress,
    principal: defaultPrincipal?.address,
    recipient: defaultRecipient?.address,
    accounts,
    authorizations: Object.fromEntries(principals.map((principal) => {
      const authorization = authorizations.get(principal.index);
      return [principal.index, {
        active: !authorization.revoked && Date.now() < authorization.expiresAt,
        expiresAt: new Date(authorization.expiresAt).toISOString()
      }];
    })),
    principalPolicies: Object.fromEntries(principals.map((principal) => [
      principal.index,
      principalPolicyConfigs[principal.address.toLowerCase()]
    ])),
    policy: { perTransactionLimit: 25, dailyLimit: 100 }
  };
}

async function paymentEvents(limit = 30) {
  const latest = await provider.getBlockNumber();
  const fromBlock = Math.max(0, latest - 5000);
  const events = await registry.queryFilter(registry.filters.PaymentRecorded(), fromBlock, latest);
  return Promise.all(events.slice(-limit).reverse().map(async (event) => {
    const block = await provider.getBlock(event.blockNumber);
    return {
      paymentId: event.args.paymentId,
      principal: event.args.principal,
      recipient: event.args.recipient,
      agent: event.args.agent,
      token: event.args.token,
      amount: ethers.formatUnits(event.args.amount, 6),
      travelRuleHash: event.args.travelRuleHash,
      authorizationIdHash: event.args.authorizationIdHash,
      transactionHash: event.transactionHash,
      blockNumber: event.blockNumber,
      timestamp: block ? Number(block.timestamp) : null
    };
  }));
}

async function blockDetails(height) {
  const block = await provider.getBlock(height, true);
  if (!block) return null;
  const transactions = await Promise.all(block.prefetchedTransactions.map(async (tx) => {
    const receipt = await provider.getTransactionReceipt(tx.hash);
    return {
      hash: tx.hash,
      from: tx.from,
      to: tx.to,
      value: ethers.formatEther(tx.value),
      gasUsed: receipt ? receipt.gasUsed.toString() : "pending",
      status: receipt ? (receipt.status === 1 ? "success" : "failed") : "pending",
      contractAddress: receipt?.contractAddress || null
    };
  }));
  return {
    number: block.number,
    hash: block.hash,
    parentHash: block.parentHash,
    timestamp: Number(block.timestamp),
    gasUsed: block.gasUsed.toString(),
    gasLimit: block.gasLimit.toString(),
    transactions
  };
}

async function handle(request, response) {
  if (request.method === "OPTIONS") {
    response.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type" });
    return response.end();
  }
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (request.method === "GET" && sendStatic(response, url.pathname)) return;
  if (request.method === "GET" && url.pathname === "/health") {
    return respond(response, 200, { ok: true, chainId: deployments.chainId, token: deployments.token, paymentRegistry: deployments.paymentRegistry });
  }
  if (request.method === "GET" && url.pathname === "/api/overview") {
    return respond(response, 200, await chainOverview());
  }
  if (request.method === "GET" && url.pathname === "/api/payments") {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 30)));
    return respond(response, 200, { payments: await paymentEvents(limit) });
  }
  if (request.method === "GET" && url.pathname === "/api/blocks") {
    const limit = Math.min(30, Math.max(1, Number(url.searchParams.get("limit") || 12)));
    const latest = await provider.getBlockNumber();
    const from = Math.max(0, latest - limit + 1);
    const blocks = await Promise.all(Array.from({ length: latest - from + 1 }, (_, index) => provider.getBlock(from + index)));
    return respond(response, 200, { blocks: blocks.reverse().filter(Boolean).map((block) => ({
      number: block.number,
      hash: block.hash,
      parentHash: block.parentHash,
      timestamp: Number(block.timestamp),
      transactionCount: block.transactions.length,
      gasUsed: block.gasUsed.toString()
    })) });
  }
  const blockMatch = url.pathname.match(/^\/api\/blocks\/(\d+)$/);
  if (request.method === "GET" && blockMatch) {
    const block = await blockDetails(Number(blockMatch[1]));
    return block ? respond(response, 200, block) : respond(response, 404, { error: "BLOCK_NOT_FOUND" });
  }
  const transactionMatch = url.pathname.match(/^\/api\/transactions\/(0x[0-9a-fA-F]{64})$/);
  if (request.method === "GET" && transactionMatch) {
    const [tx, receipt] = await Promise.all([
      provider.getTransaction(transactionMatch[1]),
      provider.getTransactionReceipt(transactionMatch[1])
    ]);
    if (!tx) return respond(response, 404, { error: "TRANSACTION_NOT_FOUND" });
    return respond(response, 200, {
      hash: tx.hash,
      from: tx.from,
      to: tx.to,
      nonce: tx.nonce,
      value: ethers.formatEther(tx.value),
      data: tx.data,
      blockNumber: receipt?.blockNumber ?? null,
      status: receipt ? (receipt.status === 1 ? "success" : "failed") : "pending",
      gasUsed: receipt?.gasUsed.toString() ?? null,
      contractAddress: receipt?.contractAddress ?? null,
      logs: receipt?.logs.map((log) => ({ address: log.address, topics: log.topics, data: log.data })) ?? []
    });
  }
  if (request.method === "POST" && url.pathname === "/authorizations/revoke") {
    const body = await readJson(request);
    const principalIndex = body.principalIndex === undefined ? 1 : Number(body.principalIndex);
    const authorization = authorizations.get(principalIndex);
    if (!authorization) return respond(response, 400, { error: "INVALID_PRINCIPAL", message: "Select a configured principal" });
    policy.revoke(authorization);
    saveAuthorizationState();
    return respond(response, 200, { authorizationId: authorization.id, principalIndex, revoked: true });
  }
  if (request.method === "POST" && url.pathname === "/authorizations/reset") {
    const body = await readJson(request);
    const principalIndex = body.principalIndex === undefined ? 1 : Number(body.principalIndex);
    const principalAccount = principals.find((account) => account.index === principalIndex);
    if (!principalAccount) return respond(response, 400, { error: "INVALID_PRINCIPAL", message: "Select a configured principal" });
    policy.revoke(authorizations.get(principalIndex));
    const authorization = policy.createAuthorization(principalAccount.address);
    authorizations.set(principalIndex, authorization);
    saveAuthorizationState();
    return respond(response, 200, { authorizationId: authorization.id, principalIndex, revoked: false, reset: true });
  }
  if (request.method === "GET" && url.pathname.startsWith("/audit/")) {
    const paymentId = url.pathname.slice("/audit/".length);
    return respond(response, 200, { paymentId, events: audit.forPayment(paymentId), result: results.get(paymentId) || null });
  }
  const paymentRequestMatch = url.pathname.match(/^\/payment-requests\/([^/]+)$/);
  if (request.method === "GET" && paymentRequestMatch) {
    const key = decodeURIComponent(paymentRequestMatch[1]);
    const paymentRequest = persistedState.paymentRequests[key];
    if (!paymentRequest) return respond(response, 404, { error: "REQUEST_NOT_FOUND" });
    if (paymentRequest.status === "PROCESSING" || paymentRequest.status === "PENDING" || paymentRequest.status === "UNKNOWN") {
      const result = await reconcilePaymentRequest(paymentRequest);
      if (result) return respond(response, 200, { status: "CONFIRMED", result });
    }
    if (paymentRequest.status === "REJECTED") return respond(response, paymentRequest.httpStatus, { status: "REJECTED", ...paymentRequest.error });
    return respond(response, 200, {
      status: paymentRequest.status,
      paymentId: paymentRequest.paymentIdText,
      transactionHash: paymentRequest.transactionHash || null,
      result: paymentRequest.result || null,
      error: paymentRequest.error || null
    });
  }
  if (request.method === "POST" && url.pathname === "/payments") {
    const body = await readJson(request);
    if (!Number.isFinite(body.amount) || body.amount <= 0 || body.amount > 100_000) {
      return respond(response, 400, { error: "INVALID_AMOUNT", message: "amount must be a positive number of pUSD" });
    }
    const principalIndex = body.principalIndex === undefined ? 1 : Number(body.principalIndex);
    const recipientIndex = body.recipientIndex === undefined ? 3 : Number(body.recipientIndex);
    const principalAccount = principals.find((account) => account.index === principalIndex);
    const recipientAccount = recipients.find((account) => account.index === recipientIndex);
    if (!principalAccount || !recipientAccount) {
      return respond(response, 400, { error: "INVALID_ACCOUNT", message: "Select a configured test principal and whitelisted recipient" });
    }
    const allowedAddress = recipientAccount.address.toLowerCase();
    const authorization = authorizations.get(principalIndex);
    const amount = Number(body.amount);
    const idempotencyKey = String(request.headers["idempotency-key"] || body.idempotencyKey || "");
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return respond(response, 400, { error: "INVALID_IDEMPOTENCY_KEY", message: "Provide an Idempotency-Key between 8 and 128 safe characters" });
    }
    const fingerprint = paymentRequestFingerprint({ amount, principalIndex, recipientIndex });
    const existingRequest = persistedState.paymentRequests[idempotencyKey];
    if (existingRequest) {
      if (existingRequest.fingerprint !== fingerprint) {
        return respond(response, 409, { error: "IDEMPOTENCY_KEY_REUSED", message: "This key was already used for a different payment request" });
      }
      if (existingRequest.status === "CONFIRMED") return respond(response, 200, { ...existingRequest.result, idempotentReplay: true });
      if (existingRequest.status === "REJECTED") return respond(response, existingRequest.httpStatus, { ...existingRequest.error, idempotentReplay: true });
      const recovered = await reconcilePaymentRequest(existingRequest);
      if (recovered) return respond(response, 200, { ...recovered, idempotentReplay: true });
      if (existingRequest.status === "REJECTED") return respond(response, existingRequest.httpStatus, { ...existingRequest.error, idempotentReplay: true });
      return respond(response, 202, { paymentId: existingRequest.paymentIdText, status: existingRequest.status === "UNKNOWN" ? "UNKNOWN" : "PENDING", message: "The original request is still being reconciled; do not submit it with a new key" });
    }
    const paymentIdText = ethers.hexlify(ethers.randomBytes(16));
    const paymentId = ethers.id(paymentIdText);
    const paymentRequest = {
      idempotencyKey,
      fingerprint,
      paymentId,
      paymentIdText,
      principalIndex,
      recipientIndex,
      amount,
      status: "PROCESSING",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    savePaymentRequest(idempotencyKey, paymentRequest);
    const amountUnits = ethers.parseUnits(String(amount), 6);
    let reservation;
    let chainTxSubmitted = false;
    try {
      reservation = policy.check({ authorization, principal: principalAccount.address, recipient: allowedAddress, amount });
      paymentRequest.reservationActive = true;
      paymentRequest.reservationDay = new Date().toISOString().slice(0, 10);
      savePaymentRequest(idempotencyKey, paymentRequest);
      reservation.reserve();
      audit.append(paymentIdText, "POLICY_PASSED", { amount, recipient: allowedAddress });
      const exchange = await vasp.exchange({ paymentId: paymentIdText, principalRef: "synthetic-principal-001", recipientRef: "synthetic-recipient-001", amount, asset: "pUSD" });
      paymentRequest.messageId = exchange.messageId;
      paymentRequest.travelRuleHash = `0x${exchange.hash}`;
      paymentRequest.status = "PROCESSING";
      paymentRequest.updatedAt = new Date().toISOString();
      savePaymentRequest(idempotencyKey, paymentRequest);
      audit.append(paymentIdText, "TRAVEL_RULE_VERIFIED", {
        messageId: exchange.messageId,
        hash: exchange.hash,
        acknowledgementVerified: vasp.verifyAcknowledgement(exchange.acknowledgement)
      });

      const principalSigner = await provider.getSigner(principalIndex);
      const agentSigner = await agent;
      const connectedToken = token.connect(principalSigner);
      const connectedRegistry = registry.connect(agentSigner);
      const balance = await connectedToken.balanceOf(await principalSigner.getAddress());
      if (balance < amountUnits) throw new Error("Test principal has insufficient pUSD. Redeploy or fund the test account.");
      const approval = await connectedToken.approve(deployments.paymentRegistry, ethers.MaxUint256);
      await approval.wait();
      const tx = await connectedRegistry.payAndRecord(
        paymentId,
        await principalSigner.getAddress(),
        allowedAddress,
        deployments.token,
        amountUnits,
        `0x${exchange.hash}`,
        ethers.keccak256(ethers.toUtf8Bytes(authorization.id))
      );
      chainTxSubmitted = true;
      paymentRequest.transactionHash = tx.hash;
      paymentRequest.status = "PENDING";
      paymentRequest.updatedAt = new Date().toISOString();
      savePaymentRequest(idempotencyKey, paymentRequest);
      const receipt = await tx.wait();
      const record = await registry.payments(paymentId);
      if (record.travelRuleHash !== `0x${exchange.hash}`) throw new Error("On-chain Travel Rule hash mismatch");
      audit.append(paymentIdText, "CONFIRMED", { txHash: receipt.hash });
      const result = { paymentId: paymentIdText, transactionHash: receipt.hash, travelRuleHash: `0x${exchange.hash}`, messageId: exchange.messageId, status: "CONFIRMED" };
      result.principal = principalAccount.address;
      result.recipient = recipientAccount.address;
      results.set(paymentIdText, result);
      paymentRequest.reservationActive = false;
      paymentRequest.status = "CONFIRMED";
      paymentRequest.result = result;
      paymentRequest.updatedAt = new Date().toISOString();
      savePaymentRequest(idempotencyKey, paymentRequest);
      return respond(response, 201, result);
    } catch (error) {
      if (chainTxSubmitted && !error.receipt) {
        paymentRequest.status = "PENDING";
        paymentRequest.updatedAt = new Date().toISOString();
        savePaymentRequest(idempotencyKey, paymentRequest);
        return respond(response, 202, { paymentId: paymentIdText, transactionHash: paymentRequest.transactionHash, status: "PENDING", message: "Transaction submitted; query its idempotency key before retrying" });
      }
      if (!chainTxSubmitted || error.receipt?.status === 0) {
        reservation?.release();
        paymentRequest.reservationActive = false;
      }
      audit.append(paymentIdText, "REJECTED", { code: error.code || "PAYMENT_FAILED", message: error.message });
      const status = error instanceof PolicyError ? 403 : 400;
      const errorBody = { paymentId: paymentIdText, error: error.code || "PAYMENT_FAILED", message: error.message };
      paymentRequest.status = "REJECTED";
      paymentRequest.httpStatus = status;
      paymentRequest.error = errorBody;
      paymentRequest.updatedAt = new Date().toISOString();
      savePaymentRequest(idempotencyKey, paymentRequest);
      return respond(response, status, errorBody);
    }
  }
  return respond(response, 404, { error: "NOT_FOUND" });
}

async function start() {
  testAccounts = await Promise.all(TEST_ACCOUNT_DEFINITIONS.map(async (definition) => ({
    ...definition,
    address: await (await provider.getSigner(definition.index)).getAddress()
  })));
  principals = testAccounts.filter((account) => account.roles.includes("PRINCIPAL"));
  recipients = testAccounts.filter((account) => account.roles.includes("RECIPIENT"));
  recoverInterruptedRequests();
  principalPolicyConfigs = Object.fromEntries(principals.map((principal) => [
    principal.address.toLowerCase(), {
      dailyLimit: 100,
      perTransactionLimit: 25,
      recipients: recipients.map((recipient) => recipient.address)
    }
  ]));
  policy = createPolicyEngine({
    dailyLimit: 100,
    perTransactionLimit: 25,
    recipients: recipients.map((account) => account.address),
    principalPolicies: principalPolicyConfigs,
    initialSpentByDay: persistedState.spentByDay,
    onSpentChange: (spentByDay) => stateStore.update((state) => { state.spentByDay = spentByDay; })
  });
  authorizations = new Map(principals.map((principal) => {
    const saved = persistedState.authorizations[principal.index];
    const authorization = saved?.principal === principal.address.toLowerCase() ? saved : policy.createAuthorization(principal.address);
    return [principal.index, authorization];
  }));
  saveAuthorizationState();
  for (const paymentRequest of Object.values(persistedState.paymentRequests)) {
    if (paymentRequest.status === "CONFIRMED" && paymentRequest.result) results.set(paymentRequest.paymentIdText, paymentRequest.result);
  }
  http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error);
      respond(response, 500, { error: "INTERNAL_ERROR", message: error.message });
    });
  }).listen(PORT, "127.0.0.1", () => {
    console.log(`Prototype API listening at http://127.0.0.1:${PORT}`);
  });
}

start().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
