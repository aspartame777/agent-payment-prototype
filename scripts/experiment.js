// Runs the production HTTP handlers against the in-process Hardhat chain.
// Fault callbacks are injected in the harness, never accepted from an HTTP client.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { ethers } = require("hardhat");
const { createApi } = require("../src/server");
const { createVaspPair } = require("../src/travel-rule");

async function fixture() {
  const [owner, principal, agent, recipient, other] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory("TestToken")).deploy(1_000_000_000n);
  const registry = await (await ethers.getContractFactory("PaymentRegistry")).deploy(agent.address);
  await (await token.transfer(principal.address, 200_000_000n)).wait();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpay-experiment-"));
  const statePath = path.join(dir, "state.json");
  const deployments = { token: token.target, paymentRegistry: registry.target, chainId: 31337 };
  const hooks = {};
  let handle;
  async function restart() { handle = await createApi({ provider: ethers.provider, statePath, deployments, hooks }); }
  async function call(method, url, body = {}, key = "") {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url, headers: { "idempotency-key": key } });
    const result = {};
    await handle(req, { writeHead(status) { result.http = status; }, end(data) { result.body = JSON.parse(data); } });
    return result;
  }
  await restart();
  return { token, registry, agent, principal, recipient, other, owner, hooks, call, restart,
    snapshot: () => JSON.parse(fs.readFileSync(statePath, "utf8")),
    pay: (key, amount = 1, recipientIndex = 3) => call("POST", "/payments", { amount, recipientIndex }, key),
    close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function faultCases() {
  const f = await fixture();
  const rows = [];
  try {
    for (const scenario of ["success", "lost-ack-restart", "duplicate-request", "revoked-after-ack",
      "amount-changed", "recipient-changed", "insufficient-balance", "mined-revert", "before-broadcast-restart", "lost-broadcast-response"]) {
      const key = "scenario-" + scenario;
      await f.call("POST", "/authorizations/reset");
      const beforeBalance = await f.token.balanceOf(f.recipient.address);
      const beforeSpend = Object.values(f.snapshot().spentByDay).reduce((a,b) => a+b, 0);
      let firstAck;
      const recovery = ["lost-ack-restart", "before-broadcast-restart", "lost-broadcast-response"].includes(scenario);
      if (scenario === "lost-ack-restart") f.hooks.dropAck = () => true;
      if (scenario === "lost-broadcast-response") f.hooks.afterBroadcast = () => { throw Error("Injected response loss"); };
      if (scenario === "before-broadcast-restart") f.hooks.beforeBroadcast = () => { throw Error("Injected interruption before RPC send"); };
      if (scenario === "mined-revert") f.hooks.beforeBroadcast = async () => {
        await (await f.token.connect(f.principal).approve(f.registry.target, 0n)).wait();
      };
      f.hooks.afterAck = async (r) => {
        if (scenario === "revoked-after-ack") await f.call("POST", "/authorizations/revoke");
        if (scenario === "amount-changed") r.amountUnits = "2000000";
        if (scenario === "recipient-changed") r.recipient = f.other.address;
        if (scenario === "insufficient-balance") {
          const balance = await f.token.balanceOf(f.principal.address);
          await (await f.token.connect(f.principal).transfer(f.owner.address, balance)).wait();
        }
      };
      const first = await f.pay(key);
      const initial = f.snapshot().paymentRequests[key];
      if (scenario === "lost-ack-restart") firstAck = f.snapshot().vaspReceipts[initial.messageId];
      delete f.hooks.dropAck;
      delete f.hooks.afterAck;
      delete f.hooks.afterBroadcast;
      delete f.hooks.beforeBroadcast;
      if (scenario === "mined-revert") await f.call("GET", "/payment-requests/" + key);
      if (recovery) await f.restart();
      if (recovery || scenario === "duplicate-request") await f.pay(key);
      const state = f.snapshot();
      const r = state.paymentRequests[key];
      const events = await f.registry.queryFilter(f.registry.filters.PaymentRecorded(r.paymentId));
      const shouldPay = recovery || ["success", "duplicate-request"].includes(scenario);
      let incorrectBindings = 0;
      for (const e of events) {
        try {
          createVaspPair({ keys: state.vaspKeys }).verifyBinding(r.message, { paymentId: e.args.paymentId,
            principalRef: f.principal.address, recipientRef: f.recipient.address, amountUnits: "1000000",
            agent: f.agent.address, asset: f.token.target, registry: f.registry.target, chainId: 31337,
            expiresAt: r.expiresAt, mandateVersion: r.mandateVersion });
          if (e.args.principal !== f.principal.address || e.args.recipient !== f.recipient.address ||
            e.args.amount !== 1_000_000n || e.args.travelRuleHash !== "0x" + r.message.hash ||
            e.args.authorizationIdHash !== ethers.id(r.mandateVersion)) incorrectBindings++;
        } catch { incorrectBindings++; }
      }
      rows.push({ scenario, firstStatus: first.body.status || "REJECTED", finalStatus: r.status,
        shouldPay, payments: events.length, incorrectBindings, recovery,
        ackRestored: firstAck ? JSON.stringify(firstAck) === JSON.stringify(r.message.acknowledgement) : null,
        balanceDeltaUnits: String(await f.token.balanceOf(f.recipient.address) - beforeBalance),
        dailySpendDelta: Object.values(state.spentByDay).reduce((a,b) => a+b, 0) - beforeSpend,
        paymentId: r.paymentId, messageId: r.messageId, mandateVersion: r.mandateVersion,
        txHash: r.result?.transactionHash || null, reason: r.error?.error || null,
        history: state.auditEvents.filter(e => e.paymentId === r.paymentIdText).map(e => e.type) });
      if (scenario === "insufficient-balance") await (await f.token.transfer(f.principal.address, 100_000_000n)).wait();
    }
    return rows;
  } finally { f.close(); }
}
module.exports = { fixture, faultCases };
