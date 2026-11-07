const { ethers } = require("hardhat");
const { createPolicyEngine, PolicyError } = require("../src/policy");
const { createVaspPair } = require("../src/travel-rule");
const { AuditLog } = require("../src/audit");

async function main() {
  const [deployer, principal, agent, recipient, otherRecipient] = await ethers.getSigners();
  const Token = await ethers.getContractFactory("TestToken", deployer);
  const token = await Token.deploy(ethers.parseUnits("1000000", 6));
  await token.waitForDeployment();
  const Registry = await ethers.getContractFactory("PaymentRegistry", deployer);
  const registry = await Registry.deploy(agent.address);
  await registry.waitForDeployment();

  await (await token.transfer(principal.address, ethers.parseUnits("100", 6))).wait();
  await (await token.connect(principal).approve(await registry.getAddress(), ethers.MaxUint256)).wait();

  const policies = createPolicyEngine({ dailyLimit: 10, perTransactionLimit: 5, recipients: [recipient.address] });
  const authorization = policies.createAuthorization(principal.address);
  const vasp = createVaspPair();
  const audit = new AuditLog();
  const paymentId = ethers.id("prototype-payment-001");
  const amount = 2;

  for (const [label, request] of [
    ["excessive amount", { recipient: recipient.address, amount: 6 }],
    ["unauthorized recipient", { recipient: otherRecipient.address, amount: 1 }]
  ]) {
    try {
      policies.check({ authorization, principal: principal.address, ...request });
      throw new Error(`Expected ${label} to be rejected`);
    } catch (error) {
      if (!(error instanceof PolicyError)) throw error;
      console.log(`PASS | ${label} | blocked before payment submission | ${error.code}`);
    }
  }

  console.log("\nScenario: signed and encrypted VASP message, then delegated token payment");
  const reservation = policies.check({ authorization, principal: principal.address, recipient: recipient.address, amount });
  audit.append(paymentId, "POLICY_PASSED", { amount });
  console.log("PASS | authorization is active and policy checks passed");
  const exchange = await vasp.exchange({
    paymentId,
    principalRef: "synthetic-principal-001",
    recipientRef: "synthetic-recipient-001",
    amount,
    asset: "pUSD"
  });
  audit.append(paymentId, "TRAVEL_RULE_VERIFIED", { messageId: exchange.messageId, hash: exchange.hash });
  console.log(`PASS | VASP message decrypted and signature verified | ${exchange.encryptedPayload.algorithm}`);
  console.log("PASS | VASP B acknowledged the message");
  reservation.reserve();

  const authorizationIdHash = ethers.keccak256(ethers.toUtf8Bytes(authorization.id));
  const travelRuleHash = `0x${exchange.hash}`;
  const tx = await registry.connect(agent).payAndRecord(
    paymentId,
    principal.address,
    recipient.address,
    await token.getAddress(),
    ethers.parseUnits(String(amount), 6),
    travelRuleHash,
    authorizationIdHash
  );
  const receipt = await tx.wait();
  audit.append(paymentId, "CONFIRMED", { txHash: receipt.hash });

  const onChain = await registry.payments(paymentId);
  const recipientBalance = await token.balanceOf(recipient.address);
  if (onChain.travelRuleHash !== travelRuleHash) throw new Error("On-chain Travel Rule hash mismatch");
  if (recipientBalance !== ethers.parseUnits(String(amount), 6)) throw new Error("Token transfer mismatch");
  console.log(`PASS | recipient received ${ethers.formatUnits(recipientBalance, 6)} pUSD`);
  console.log(`PASS | on-chain Travel Rule hash matches message | ${travelRuleHash}`);
  console.log(`PASS | transaction confirmed | ${receipt.hash}`);

  console.log("\nScenario: duplicate message is blocked");
  vasp.acceptDuplicate(exchange.messageId);
  throw new Error("Expected duplicate message to be rejected");
}

main().catch((error) => {
  if (error.message === "Replay detected") {
    console.log("PASS | duplicate Travel Rule message blocked | message ID already processed");
    console.log("\nAll standalone demo scenarios passed.");
    process.exitCode = 0;
    return;
  }
  console.error(error);
  process.exitCode = 1;
});
