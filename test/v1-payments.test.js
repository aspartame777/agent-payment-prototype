const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ethers } = require("hardhat");
const { StateStore } = require("../src/state-store");
const { TEST_ACCOUNT_DEFINITIONS } = require("../src/test-accounts");
const { walletForIndex, createV1Payments } = require("../src/payments-v1");
const { verifyPackage } = require("../verifier/agentpay-verify");

describe("AgentPay v1 payments module", function () {
  it("issues, settles, and reads a receipt through the v1 module", async function () {
    const signers = await ethers.getSigners();
    const Token = await ethers.getContractFactory("TestToken");
    const token = await Token.deploy(ethers.parseUnits("1000000", 6));
    await token.waitForDeployment();

    const testAccounts = await Promise.all(
      TEST_ACCOUNT_DEFINITIONS.map(async (definition) => ({
        ...definition,
        address: await walletForIndex(ethers.provider, definition.index).getAddress()
      }))
    );
    for (const account of testAccounts.filter((a) => a.roles.includes("PRINCIPAL"))) {
      await (await token.transfer(account.address, ethers.parseUnits("100", 6))).wait();
    }

    const LegacyRegistry = await ethers.getContractFactory("PaymentRegistry");
    const legacy = await LegacyRegistry.deploy(testAccounts[2].address);
    await legacy.waitForDeployment();

    const DelegationRegistry = await ethers.getContractFactory("DelegationRegistry");
    const delegation = await DelegationRegistry.deploy();
    await delegation.waitForDeployment();
    const VaspRegistry = await ethers.getContractFactory("VaspRegistry");
    const vaspRegistry = await VaspRegistry.deploy();
    await vaspRegistry.waitForDeployment();
    const AgentPayPayment = await ethers.getContractFactory("AgentPayPayment");
    const payment = await AgentPayPayment.deploy(delegation.target, vaspRegistry.target);
    await payment.waitForDeployment();
    await (await delegation.setPaymentContract(payment.target)).wait();

    const vaspAWallet = walletForIndex(ethers.provider, 13);
    const vaspBWallet = walletForIndex(ethers.provider, 14);
    const vaspAId = ethers.id("VASP-A");
    const vaspBId = ethers.id("VASP-B");
    await (await vaspRegistry.registerVasp(vaspAId, vaspAWallet.address)).wait();
    await (await vaspRegistry.registerVasp(vaspBId, vaspBWallet.address)).wait();
    await (await token.connect(walletForIndex(ethers.provider, 1)).approve(payment.target, ethers.MaxUint256)).wait();

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpay-v1-"));
    try {
      const deployments = {
        scheme: "v1",
        deploymentId: "test-v1",
        chainId: Number((await ethers.provider.getNetwork()).chainId),
        token: token.target,
        paymentRegistry: legacy.target,
        delegationRegistry: delegation.target,
        vaspRegistry: vaspRegistry.target,
        agentPayPayment: payment.target,
        merchantIndex: 12,
        vaspA: { label: "VASP-A", vaspId: vaspAId, signerIndex: 13 },
        vaspB: { label: "VASP-B", vaspId: vaspBId, signerIndex: 14 },
        testAccounts
      };
      const stateStore = new StateStore(path.join(directory, "state.json"));
      const v1 = await createV1Payments({ deployments, provider: ethers.provider, stateStore });

      const resourceHash = ethers.id("premium-report");
      const packageV1 = await v1.issue({
        principalIndex: 1,
        recipientIndex: 3,
        amount: 2,
        resourceHash,
        invoiceNonce: 1
      });
      await v1.settle(packageV1);
      const receipt = await v1.receipt(packageV1.paymentId);

      assert.equal(receipt.settled, true);
      assert.equal(receipt.principal, testAccounts[1].address);
      assert.equal(receipt.recipient, testAccounts[3].address);
      assert.equal(receipt.travelRulePayloadHash, packageV1.travelRulePayloadHash);
      assert.equal(receipt.transactionReference, packageV1.paymentId);

      const verification = verifyPackage(packageV1, deployments);
      assert.equal(verification.ok, true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
