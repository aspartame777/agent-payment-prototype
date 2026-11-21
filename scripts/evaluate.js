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
  const notes = "相同委托人、收款人、授权规则和请求金额，每组各 " + samples +
    " 笔，交替执行。两组预先批准代币额度。直接组由代理 transferFrom，完整组经过 API 处理、文件持久化、VASP 交换和合约登记。时延包含本机处理与 Hardhat 自动出块，未计 HTTP 网络传输。Gas 差值包括登记成本。传输字节仅计序列化密文信封及签名 ACK。";
  const report = { generatedAt: new Date().toISOString(), chainId: 31337, samples, timings, components, metrics, cases, notes };
  const rows = cases.map(r => `| ${r.scenario} | ${r.firstStatus} | ${r.finalStatus} | ${r.payments} | ${r.dailySpendDelta} |`);
  const md = ["# 代理支付一致性实验", "", notes, "",
    "| 路径 | 中位延迟 (ms) | P95 (ms) | 中位 Gas | VASP 字节/笔（中位） |", "|---|---:|---:|---:|---:|",
    ...Object.entries(timings).map(([k,v]) => `| ${k} | ${v.latencyMs.median} | ${v.latencyMs.p95.toFixed(3)} | ${v.gas.median} | ${v.vaspBytes.median ?? 0} |`), "",
    `单模块中位耗时（ms）：策略检查 ${components.policyCheckMs.median}，已撤销拒绝 ${components.revokedRejectionMs.median}，VASP 交换 ${components.vaspExchangeMs.median}。`, "",
    "| 场景 | 首次结果 | 最终结果 | 链上付款次数 | 额度净占用 (pUSD) |", "|---|---|---|---:|---:|", ...rows, "",
    `错绑 ${metrics.incorrectBindings}，重复付款 ${metrics.duplicatePayments}，未授权付款 ${metrics.unauthorizedPayments}，未决请求 ${metrics.unresolvedRequests}，故障恢复 ${metrics.successfulRecoveries}/${metrics.recoveryAttempts}。`,
    "", "同目录 JSON 提供付款 ID、消息 ID、授权版本、交易哈希、状态轨迹和实测余额变化。"].join("\n");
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
