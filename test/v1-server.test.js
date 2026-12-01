const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { ethers } = require("hardhat");
const { createApi } = require("../src/server");
const { StateStore } = require("../src/state-store");
const { TEST_ACCOUNT_DEFINITIONS } = require("../src/test-accounts");
const { walletForIndex } = require("../src/payments-v1");

function request(method, url, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body || {}))]);
  Object.assign(req, { method, url, headers: {} });
  const result = {};
  const res = {
    writeHead(status) { result.status = status; },
    end(data) { result.body = JSON.parse(data); }
  };
  return { req, res, result };
}

describe("AgentPay v1 402 server endpoints", function () {
  it("returns a 402 package, settles it, and then unlocks the resource", async function () {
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
    await (await token.connect(walletForIndex(ethers.provider, 1)).approve(payment.target, ethers.MaxUint256)).wait();

    const vaspAWallet = walletForIndex(ethers.provider, 13);
    const vaspBWallet = walletForIndex(ethers.provider, 14);
    const vaspAId = ethers.id("VASP-A");
    const vaspBId = ethers.id("VASP-B");
    await (await vaspRegistry.registerVasp(vaspAId, vaspAWallet.address)).wait();
    await (await vaspRegistry.registerVasp(vaspBId, vaspBWallet.address)).wait();

    const deployments = {
      scheme: "v1",
      deploymentId: "test-server-v1",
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

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpay-v1-server-"));
    try {
      const handle = await createApi({
        provider: ethers.provider,
        deployments,
        statePath: path.join(directory, "state.json"),
        hooks: {}
      });

      const challenge = request("GET", "/api/v1/resource?principalIndex=1&recipientIndex=3&amount=2&resource=premium");
      await handle(challenge.req, challenge.res);
      assert.equal(challenge.result.status, 402);
      assert.equal(challenge.result.body.status, "PAYMENT_REQUIRED");

      const settle = request("POST", "/api/v1/settle", challenge.result.body);
      await handle(settle.req, settle.res);
      assert.equal(settle.result.status, 201);
      assert.equal(settle.result.body.receipt.settled, true);

      const unlock = request("GET", `/api/v1/resource?paymentId=${settle.result.body.paymentId}`);
      await handle(unlock.req, unlock.res);
      assert.equal(unlock.result.status, 200);
      assert.match(unlock.result.body.content, /chain-verified agent payment/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
