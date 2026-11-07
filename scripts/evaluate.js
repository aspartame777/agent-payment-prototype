const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("hardhat");
const { createPolicyEngine, PolicyError } = require("../src/policy");
const { createVaspPair } = require("../src/travel-rule");

const samples = Math.max(3, Math.min(100, Number(process.env.EVAL_SAMPLES || 10)));
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const percentile95 = (values) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
const summarize = (values) => ({ medianMs: Number(median(values).toFixed(3)), p95Ms: Number(percentile95(values).toFixed(3)) });
const timed = async (operation) => {
  const start = process.hrtime.bigint();
  const result = await operation();
  return { result, elapsedMs: Number(process.hrtime.bigint() - start) / 1e6 };
};

async function main() {
  const [deployer, principal, agent, recipient, nonWhitelisted] = await ethers.getSigners();
  const Token = await ethers.getContractFactory("TestToken", deployer);
  const token = await Token.deploy(ethers.parseUnits("1000000", 6));
  await token.waitForDeployment();
  const Registry = await ethers.getContractFactory("PaymentRegistry", deployer);
  const registry = await Registry.deploy(agent.address);
  await registry.waitForDeployment();
  await (await token.transfer(principal.address, ethers.parseUnits(String(samples * 3 + 10), 6))).wait();
  await (await token.connect(principal).approve(await registry.getAddress(), ethers.MaxUint256)).wait();

  const policy = createPolicyEngine({ dailyLimit: 1000, perTransactionLimit: 25, recipients: [recipient.address] });
  const authorization = policy.createAuthorization(principal.address);
  const policyTimes = [];
  const revokedAuthorizationTimes = [];
  const outcomes = { allowed: 0, overLimit: 0, nonWhitelisted: 0, revoked: 0, expired: 0 };
  for (let i = 0; i < samples; i++) {
    const checked = await timed(() => policy.check({ authorization, principal: principal.address, recipient: recipient.address, amount: 1 }));
    policyTimes.push(checked.elapsedMs);
    checked.result.reserve();
    outcomes.allowed++;
  }
  for (const [key, request, auth] of [
    ["overLimit", { principal: principal.address, recipient: recipient.address, amount: 26 }, authorization],
    ["nonWhitelisted", { principal: principal.address, recipient: nonWhitelisted.address, amount: 1 }, authorization],
    ["revoked", { principal: principal.address, recipient: recipient.address, amount: 1 }, (() => { const value = policy.createAuthorization(principal.address); policy.revoke(value); return value; })()],
    ["expired", { principal: principal.address, recipient: recipient.address, amount: 1 }, policy.createAuthorization(principal.address, { expiresInMs: -1 })]
  ]) {
    const measured = await timed(() => {
      try { policy.check({ authorization: auth, ...request }); return "ACCEPTED"; }
      catch (error) { if (!(error instanceof PolicyError)) throw error; return error.code; }
    });
    if (measured.result === "ACCEPTED") throw new Error(`${key} scenario unexpectedly passed policy`);
    outcomes[key] = 1;
    if (key === "revoked") revokedAuthorizationTimes.push(measured.elapsedMs);
  }

  const vasp = createVaspPair();
  const vaspTimes = [];
  const messageSizes = [];
  const baselineTimes = [];
  const baselineGas = [];
  const delegatedTimes = [];
  const delegatedGas = [];
  const amountUnits = ethers.parseUnits("1", 6);
  for (let i = 0; i < samples; i++) {
    const baseline = await timed(async () => {
      const tx = await token.connect(principal).transfer(recipient.address, amountUnits);
      const receipt = await tx.wait();
      baselineGas.push(Number(receipt.gasUsed));
    });
    baselineTimes.push(baseline.elapsedMs);

    const travelRule = await timed(() => vasp.exchange({
      paymentId: `eval-${i}-${ethers.hexlify(ethers.randomBytes(4))}`,
      principalRef: principal.address,
      recipientRef: recipient.address,
      amount: 1,
      asset: "pUSD"
    }));
    vaspTimes.push(travelRule.elapsedMs);
    messageSizes.push(
      Buffer.byteLength(JSON.stringify(travelRule.result.payload))
      + Buffer.byteLength(JSON.stringify(travelRule.result.encryptedPayload))
      + Buffer.byteLength(JSON.stringify({ signature: travelRule.result.signature }))
      + Buffer.byteLength(JSON.stringify(travelRule.result.acknowledgement))
    );

    const delegated = await timed(async () => {
      const paymentId = ethers.id(`eval-chain-${i}-${ethers.hexlify(ethers.randomBytes(4))}`);
      const tx = await registry.connect(agent).payAndRecord(
        paymentId, principal.address, recipient.address, await token.getAddress(), amountUnits,
        `0x${travelRule.result.hash}`, ethers.keccak256(ethers.toUtf8Bytes(authorization.id))
      );
      const receipt = await tx.wait();
      delegatedGas.push(Number(receipt.gasUsed));
    });
    delegatedTimes.push(delegated.elapsedMs + travelRule.elapsedMs);
  }

  const result = {
    generatedAt: new Date().toISOString(),
    environment: { chainId: Number((await ethers.provider.getNetwork()).chainId), samples, node: process.version },
    policyOutcomes: outcomes,
    policyCheckLatency: summarize(policyTimes),
    revokedAuthorizationLatency: summarize(revokedAuthorizationTimes),
    vaspExchangeLatency: summarize(vaspTimes),
    travelRuleMessageSizeBytes: summarize(messageSizes),
    baselineTokenTransfer: { latency: summarize(baselineTimes), gasUsed: summarize(baselineGas) },
    delegatedPaymentWithTravelRule: { latency: summarize(delegatedTimes), gasUsed: summarize(delegatedGas) },
    overhead: {
      medianLatencyMs: Number((median(delegatedTimes) - median(baselineTimes)).toFixed(3)),
      medianGas: median(delegatedGas) - median(baselineGas)
    },
    notes: [
      "Synthetic local Hardhat measurements; not representative of public-chain or production VASP performance.",
      "Latency is wall-clock time in one local run; rerun multiple times and report variation for formal conclusions.",
      "Message size counts serialized synthetic payload, encrypted envelope, and signed acknowledgement; transport framing is excluded."
    ]
  };

  const outputDirectory = path.join(__dirname, "..", "reports");
  fs.mkdirSync(outputDirectory, { recursive: true });
  fs.writeFileSync(path.join(outputDirectory, "evaluation-latest.json"), `${JSON.stringify(result, null, 2)}\n`);
  const markdown = [
    "# AgentPay Prototype Evaluation",
    "",
    `Generated: ${result.generatedAt}`,
    `Environment: local Hardhat chain ${result.environment.chainId}; ${samples} samples per timing scenario; Node ${result.environment.node}.`,
    "",
    "## Results",
    "",
    "| Measure | Median | P95 / Outcome |",
    "|---|---:|---:|",
    `| Policy check | ${result.policyCheckLatency.medianMs} ms | ${result.policyCheckLatency.p95Ms} ms p95 |`,
    `| Revoked authorization rejection | ${result.revokedAuthorizationLatency.medianMs} ms | ${result.revokedAuthorizationLatency.p95Ms} ms p95 |`,
    `| VASP encrypt, exchange, decrypt, verify and acknowledge | ${result.vaspExchangeLatency.medianMs} ms | ${result.vaspExchangeLatency.p95Ms} ms p95 |`,
    `| Serialized Travel Rule data | ${result.travelRuleMessageSizeBytes.medianMs} bytes | ${result.travelRuleMessageSizeBytes.p95Ms} bytes p95 |`,
    `| Baseline ERC-20 transfer | ${result.baselineTokenTransfer.latency.medianMs} ms | ${result.baselineTokenTransfer.gasUsed.medianMs} gas median |`,
    `| Delegated payment plus Travel Rule | ${result.delegatedPaymentWithTravelRule.latency.medianMs} ms | ${result.delegatedPaymentWithTravelRule.gasUsed.medianMs} gas median |`,
    `| Added median latency / gas | ${result.overhead.medianLatencyMs} ms | ${result.overhead.medianGas} gas |`,
    `| Policy scenarios | ${outcomes.allowed} allowed | ${outcomes.overLimit} over-limit, ${outcomes.nonWhitelisted} non-whitelisted, ${outcomes.revoked} revoked, ${outcomes.expired} expired rejected |`,
    "",
    "## Method and Limits",
    "",
    ...result.notes.map((note) => `- ${note}`),
    "- This report measures the current prototype and does not establish legal compliance or production security."
  ].join("\n");
  fs.writeFileSync(path.join(outputDirectory, "evaluation-latest.md"), `${markdown}\n`);
  console.log(markdown);
  console.log(`\nSaved reports/evaluation-latest.json and reports/evaluation-latest.md`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
