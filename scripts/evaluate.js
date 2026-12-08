const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { ethers } = require("hardhat");
const { createVaspPair } = require("../src/travel-rule");
const { createPolicyEngine } = require("../src/policy");
const { fixture, faultCases } = require("./experiment");

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median: Number(median.toFixed(3)), p95: sorted[Math.ceil(sorted.length * .95) - 1] };
}

async function compare(samples) {
  const f = await fixture();
  const directMs = [], fullMs = [], directGas = [], fullGas = [], wireBytes = [];
  try {
    // Both arms start with the same allowance, rules, account and request load.
    await (await f.token.connect(f.principal).approve(f.agent.address, ethers.MaxUint256)).wait();
    await (await f.token.connect(f.principal).approve(f.registry.target, ethers.MaxUint256)).wait();
    const policy = createPolicyEngine({ dailyLimit: 100, perTransactionLimit: 25, recipients: [f.recipient.address] });
    const mandate = f.snapshot().authorizations["1"];
    async function direct() {
      const start = performance.now();
      const check = policy.check({ authorization: mandate, principal: f.principal.address, recipient: f.recipient.address, amount: 1 });
      check.reserve();
      const tx = await f.token.connect(f.agent).transferFrom(f.principal.address, f.recipient.address, 1_000_000n);
      const receipt = await tx.wait();
      directMs.push(performance.now() - start);
      directGas.push(Number(receipt.gasUsed));
    }
    async function full(i) {
      const start = performance.now();
      const { body } = await f.pay("benchmark-" + i);
      fullMs.push(performance.now() - start);
      assert.equal(body.status, "CONFIRMED");
      const receipt = await ethers.provider.getTransactionReceipt(body.transactionHash);
      fullGas.push(Number(receipt.gasUsed));
      const { evidence } = (await f.call("GET", "/audit/" + body.paymentId)).body;
      const envelope = { ...evidence.encryptedPayload, signature: evidence.signature };
      wireBytes.push(Buffer.byteLength(JSON.stringify(envelope)) + Buffer.byteLength(JSON.stringify(evidence.acknowledgement)));
    }
    for (let i = 0; i < samples; i++) {
      if (i % 2) { await full(i); await direct(); } else { await direct(); await full(i); }
    }
    return { direct: { latencyMs: distribution(directMs), gas: distribution(directGas), vaspBytes: 0 },
      full: { latencyMs: distribution(fullMs), gas: distribution(fullGas), vaspBytes: distribution(wireBytes) } };
  } finally { f.close(); }
}

async function measureComponents(samples) {
  const pair = createVaspPair();
  const policy = createPolicyEngine({ dailyLimit: 100, perTransactionLimit: 25, recipients: ["recipient"] });
  const authorization = policy.createAuthorization("principal");
  const revoked = policy.createAuthorization("principal");
  policy.revoke(revoked);
  const checkMs = [], revokeMs = [], exchangeMs = [];
  const input = { principal: "principal", recipient: "recipient", amount: 1 };
  for (let i = 0; i < samples; i++) {
    let start = performance.now();
    policy.check({ ...input, authorization });
    checkMs.push(performance.now() - start);
    start = performance.now();
    assert.throws(() => policy.check({ ...input, authorization: revoked }), e => e.code === "AUTH_REVOKED");
    revokeMs.push(performance.now() - start);
    start = performance.now();
    await pair.exchange({ paymentId: "component-" + i, principalRef: "principal", recipientRef: "recipient",
      mandateVersion: authorization.id, expiresAt: authorization.expiresAt, amountUnits: "1000000", asset: "pUSD" });
    exchangeMs.push(performance.now() - start);
  }
  return { policyCheckMs: distribution(checkMs), revokedRejectionMs: distribution(revokeMs), vaspExchangeMs: distribution(exchangeMs) };
}

async function main() {
  const samples = Number(process.env.EVAL_SAMPLES || 10);
  if (!Number.isInteger(samples) || samples < 1 || samples > 100) throw Error("EVAL_SAMPLES must be an integer from 1 to 100");
  const timings = await compare(samples);
  const components = await measureComponents(samples);
  const cases = await faultCases();
  const recovery = cases.filter(r => r.recovery);
  const metrics = {
    incorrectBindings: cases.reduce((sum,r) => sum + r.incorrectBindings, 0),
    duplicatePayments: cases.reduce((sum,r) => sum + Math.max(0, r.payments - 1), 0),
    unauthorizedPayments: cases.filter(r => !r.shouldPay).reduce((sum,r) => sum + r.payments, 0),
    unresolvedRequests: cases.filter(r => !["CONFIRMED", "REJECTED"].includes(r.finalStatus)).length,
    successfulRecoveries: recovery.filter(r => r.finalStatus === "CONFIRMED" && r.payments === 1 && !r.incorrectBindings && r.ackRestored !== false).length,
    recoveryAttempts: recovery.length
  };
  const notes = "Same principal, recipient, authorization rules, and amount in each arm, with " + samples +
    " payments per arm executed alternately. Both arms pre-approved token allowance. The direct arm used agent transferFrom; the full arm included API processing, file persistence, VASP exchange, and contract recording. Latency includes local processing and Hardhat auto-mining but excludes HTTP transport. Gas includes recording cost. Wire bytes include only the serialized encrypted envelope and signed acknowledgement.";
  const report = { generatedAt: new Date().toISOString(), chainId: 31337, samples, timings, components, metrics, cases, notes };
  const rows = cases.map(r => `| ${r.scenario} | ${r.firstStatus} | ${r.finalStatus} | ${r.payments} | ${r.dailySpendDelta} |`);
  const md = ["# AgentPay Payment Consistency Experiment", "", notes, "",
    "| Path | Median latency (ms) | P95 (ms) | Median gas | VASP bytes/payment (median) |", "|---|---:|---:|---:|---:|",
    ...Object.entries(timings).map(([k,v]) => `| ${k} | ${v.latencyMs.median} | ${v.latencyMs.p95.toFixed(3)} | ${v.gas.median} | ${v.vaspBytes.median ?? 0} |`), "",
    `Module medians (ms): policy check ${components.policyCheckMs.median}, revoked rejection ${components.revokedRejectionMs.median}, VASP exchange ${components.vaspExchangeMs.median}.`, "",
    "| Scenario | First result | Final result | On-chain payments | Net budget used (pUSD) |", "|---|---|---|---:|---:|", ...rows, "",
    `Incorrect bindings ${metrics.incorrectBindings}, duplicate payments ${metrics.duplicatePayments}, unauthorized payments ${metrics.unauthorizedPayments}, unresolved requests ${metrics.unresolvedRequests}, successful recoveries ${metrics.successfulRecoveries}/${metrics.recoveryAttempts}.`,
    "", "The JSON file in the same directory contains payment IDs, message IDs, mandate versions, transaction hashes, state traces, and measured balance changes."].join("\n");
  const dir = path.join(__dirname, "..", "reports");
  fs.writeFileSync(path.join(dir, "evaluation-latest.json"), JSON.stringify(report, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "evaluation-latest.md"), md + "\n");
  console.log(md);
  for (const r of cases) {
    assert.equal(r.payments, Number(r.shouldPay), r.scenario);
    assert.equal(r.finalStatus, r.shouldPay ? "CONFIRMED" : "REJECTED", r.scenario);
    assert.equal(r.balanceDeltaUnits, r.shouldPay ? "1000000" : "0", r.scenario);
    assert.equal(r.dailySpendDelta, Number(r.shouldPay), r.scenario);
  }
  assert.equal(metrics.incorrectBindings, 0);
  assert.equal(metrics.successfulRecoveries, metrics.recoveryAttempts);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
