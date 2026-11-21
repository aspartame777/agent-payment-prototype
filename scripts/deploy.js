const { ethers } = require("hardhat");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_ACCOUNT_DEFINITIONS } = require("../src/test-accounts");

async function main() {
  const signers = await ethers.getSigners();
  const deployer = signers[0];
  const agent = signers[2];
  const Token = await ethers.getContractFactory("TestToken");
  const token = await Token.deploy(ethers.parseUnits("1000000", 6));
  await token.waitForDeployment();
  const testAccounts = await Promise.all(TEST_ACCOUNT_DEFINITIONS.map(async (definition) => ({
    ...definition,
    address: await signers[definition.index].getAddress()
  })));
  for (const principal of testAccounts.filter((account) => account.roles.includes("PRINCIPAL"))) {
    await (await token.transfer(principal.address, ethers.parseUnits("100", 6))).wait();
  }

  const Registry = await ethers.getContractFactory("PaymentRegistry");
  const registry = await Registry.deploy(agent.address);
  await registry.waitForDeployment();

  const addresses = {
    deploymentId: require("node:crypto").randomUUID(),
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    deployer: deployer.address,
    authorizedAgent: agent.address,
    token: await token.getAddress(),
    paymentRegistry: await registry.getAddress(),
    testAccounts
  };
  fs.writeFileSync(path.join(__dirname, "..", "deployments.json"), `${JSON.stringify(addresses, null, 2)}\n`);
  console.log(JSON.stringify(addresses, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
