const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createPublicKey } = require("node:crypto");
const { ethers } = require("ethers");
const { createPolicyEngine } = require("./policy");
const { createPayments, localAgent } = require("./payments");
const { createV1Payments } = require("./payments-v1");
const { AuditLog } = require("./audit");
const { StateStore } = require("./state-store");
const { TEST_ACCOUNT_DEFINITIONS } = require("./test-accounts");

const PORT = Number(process.env.PORT || 3000);
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8545";
const deploymentPath = path.join(__dirname, "..", "deployments.json");
const publicDir = path.join(__dirname, "..", "public");

const TOKEN_ABI = ["function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"];
const REGISTRY_ABI = [
  "function authorizedAgent() view returns (address)",
  "function payAndRecord(bytes32,address,address,address,uint256,bytes32,bytes32)",
  "function payments(bytes32) view returns (address principal,address agent,address recipient,address token,uint256 amount,bytes32 travelRuleHash,bytes32 authorizationIdHash,uint64 timestamp)",
  "event PaymentRecorded(bytes32 indexed paymentId,address indexed principal,address indexed recipient,address agent,address token,uint256 amount,bytes32 travelRuleHash,bytes32 authorizationIdHash)"
];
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
  response.end(JSON.stringify(body, (_key, value) => (typeof value === "bigint" ? value.toString() : value)));
}

async function createApi({ provider, deployments, statePath, hooks }) {
  const agent = provider.getSigner(2);
  const stateFile = deployments.deploymentId ? `prototype-${deployments.deploymentId}.json` : "prototype-state.json";
  const stateStore = new StateStore(statePath || path.join(__dirname, "..", "data", stateFile));
  const persistedState = stateStore.get();
  if (persistedState.deploymentId && persistedState.deploymentId !== deployments.deploymentId)
    throw Error("State file belongs to a different deployment");
  persistedState.deploymentId = deployments.deploymentId;
  let testAccounts = null;
  let principals = [];
  let recipients = [];
  let principalPolicyConfigs = {};
  let policy;
  let payments;
  let v1 = null;
  const audit = new AuditLog(persistedState.auditEvents);
  let authorizations = new Map();
  const token = new ethers.Contract(deployments.token, TOKEN_ABI, provider);
  const registry = new ethers.Contract(deployments.paymentRegistry, REGISTRY_ABI, provider);

  function saveAuthorizationState() {
    stateStore.update((state) => {
      state.authorizations = Object.fromEntries(authorizations);
    });
  }

  function requestFor(key) {
    const requests = persistedState.paymentRequests;
    return Object.hasOwn(requests, key) ? requests[key] : null;
  }

  function replyPayment(response, r, replay) {
    if (r.status === "CONFIRMED") return respond(response, replay ? 200 : 201, { ...r.result, idempotentReplay: replay });
    if (r.status === "REJECTED") return respond(response, r.httpStatus, { ...r.error, idempotentReplay: replay });
    return respond(response, 202, { status: r.status, paymentId: r.paymentIdText, transactionHash: r.transactionHash || null });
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
      const id = url.pathname.slice("/audit/".length);
      const entry = Object.values(persistedState.paymentRequests).find(r => r.paymentId === id || r.paymentIdText === id);
      const paymentId = entry?.paymentIdText || id;
      return respond(response, 200, { paymentId, chainPaymentId: entry?.paymentId, status: entry?.status,
        events: audit.forPayment(paymentId), result: entry?.result || null, evidence: entry?.message || null,
        receiverAcknowledgement: persistedState.vaspReceipts?.[entry?.messageId] || null,
        verificationKeys: entry?.message ? Object.fromEntries(["sender", "receiver"].map(role =>
          [role, createPublicKey(persistedState.vaspKeys[role]).export({ type: "spki", format: "pem" })])) : null });
    }
    if (v1 && request.method === "GET" && url.pathname === "/api/v1/resource") {
      const paymentId = url.searchParams.get("paymentId");
      if (paymentId) {
        const receipt = await v1.receipt(paymentId);
        return receipt.settled
          ? respond(response, 200, {
              resource: "AgentPay premium report",
              content: "This resource is unlocked by a chain-verified agent payment.",
              receipt
            })
          : respond(response, 402, { status: "UNSETTLED", receipt });
      }
      const principalIndex = Number(url.searchParams.get("principalIndex") || 1);
      const recipientIndex = Number(url.searchParams.get("recipientIndex") || 3);
      const amount = Number(url.searchParams.get("amount") || 2);
      const resourceHash = ethers.id(url.searchParams.get("resource") || "premium-report");
      const packageV1 = await v1.issue({
        principalIndex,
        recipientIndex,
        amount,
        resourceHash,
        invoiceNonce: Date.now()
      });
      return respond(response, 402, { status: "PAYMENT_REQUIRED", scheme: "agentpay-402-v1", ...packageV1 });
    }
    if (v1 && request.method === "POST" && url.pathname === "/api/v1/settle") {
      const body = await readJson(request);
      if (!body.intent || !body.mandateHash) {
        return respond(response, 400, { error: "INVALID_SETTLEMENT_PACKAGE" });
      }
      body.intent.amount = BigInt(body.intent.amount);
      const paymentId = await v1.settle(body);
      return respond(response, 201, { paymentId, receipt: await v1.receipt(paymentId) });
    }
    const paymentRequestMatch = url.pathname.match(/^\/payment-requests\/([^/]+)$/);
    if (request.method === "GET" && paymentRequestMatch) {
      const r = requestFor(decodeURIComponent(paymentRequestMatch[1]));
      if (!r) return respond(response, 404, { error: "REQUEST_NOT_FOUND" });
      await payments.progress(r, false);
      if (r.status === "REJECTED") return respond(response, r.httpStatus, { status: r.status, ...r.error });
      return respond(response, 200, { status: r.status, paymentId: r.paymentIdText,
        transactionHash: r.transactionHash || null, result: r.result || null });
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
      const amount = body.amount;
      let amountUnits;
      try { amountUnits = ethers.parseUnits(String(amount), 6); }
      catch { return respond(response, 400, { error: "INVALID_AMOUNT", message: "Use at most six decimal places" }); }
      const idempotencyKey = String(request.headers["idempotency-key"] || body.idempotencyKey || "");
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        return respond(response, 400, { error: "INVALID_IDEMPOTENCY_KEY", message: "Provide an Idempotency-Key between 8 and 128 safe characters" });
      }
      const fingerprint = JSON.stringify({ amount: String(amount), principalIndex, recipientIndex });
      const existing = requestFor(idempotencyKey);
      if (existing && existing.fingerprint !== fingerprint)
        return respond(response, 409, { error: "IDEMPOTENCY_KEY_REUSED", message: "This key belongs to another payment" });
      const r = existing || payments.begin({ key: idempotencyKey, fingerprint, principal: principalAccount,
        recipient: recipientAccount, amount, amountUnits });
      await payments.progress(r);
      return replyPayment(response, r, Boolean(existing));
    }
    return respond(response, 404, { error: "NOT_FOUND" });
  }

  testAccounts = await Promise.all(TEST_ACCOUNT_DEFINITIONS.map(async (definition) => ({
    ...definition,
    address: await (await provider.getSigner(definition.index)).getAddress()
  })));
  principals = testAccounts.filter((account) => account.roles.includes("PRINCIPAL"));
  recipients = testAccounts.filter((account) => account.roles.includes("RECIPIENT"));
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
    initialSpentByDay: persistedState.spentByDay
  });
  authorizations = new Map(principals.map((principal) => {
    const saved = persistedState.authorizations[principal.index];
    const authorization = saved?.principal === principal.address.toLowerCase() ? saved : policy.createAuthorization(principal.address);
    return [principal.index, authorization];
  }));
  saveAuthorizationState();
  const network = await provider.getNetwork();
  if (network.chainId !== 31337n || Number(network.chainId) !== deployments.chainId) throw Error("Expected local Hardhat deployment");
  const signer = localAgent(await registry.authorizedAgent(), provider);
  payments = createPayments({ store: stateStore, policy, authorizations, registry, token, signer,
    principalSigner: index => provider.getSigner(index), chainId: Number(network.chainId), hooks });
  if (deployments.scheme === "v1") {
    v1 = await createV1Payments({ deployments, provider, stateStore });
  }
  for (const r of Object.values(persistedState.paymentRequests)) {
    await payments.progress(r);
  }
  return handle;
}

async function start() {
  const deployments = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  const provider = new ethers.JsonRpcProvider(RPC_URL, undefined, { cacheTimeout: -1 });
  const handle = await createApi({ provider, deployments, statePath: process.env.STATE_PATH });
  http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error);
      respond(response, 500, { error: "INTERNAL_ERROR", message: error.message });
    });
  }).listen(PORT, "127.0.0.1", () => {
    console.log(`Prototype API listening at http://127.0.0.1:${PORT}`);
  });
}

module.exports = { createApi };

if (require.main === module) start().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
