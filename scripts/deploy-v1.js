const { ethers } = require("hardhat");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { TEST_ACCOUNT_DEFINITIONS } = require("../src/test-accounts");

async function main({writeDeployment = true} = {}) {
  const signers = await ethers.getSigners();
  const deployer = signers[0];
  const agent = signers[2];

  const Token = await ethers.getContractFactory("TestToken");
  const token = await Token.deploy(ethers.parseUnits("1000000", 6));
  await token.waitForDeployment();

  const testAccounts = await Promise.all(
    TEST_ACCOUNT_DEFINITIONS.map(async (definition) => ({
      ...definition,
      address: await signers[definition.index].getAddress()
    }))
  );
  for (const principal of testAccounts.filter((account) => account.roles.includes("PRINCIPAL"))) {
    await (await token.transfer(principal.address, ethers.parseUnits("100", 6))).wait();
  }

  const LegacyRegistry = await ethers.getContractFactory("PaymentRegistry");
  const legacyRegistry = await LegacyRegistry.deploy(agent.address);
  await legacyRegistry.waitForDeployment();

  const DelegationRegistry = await ethers.getContractFactory("DelegationRegistry");
  const delegationRegistry = await DelegationRegistry.deploy();
  await delegationRegistry.waitForDeployment();

  const VaspRegistry = await ethers.getContractFactory("VaspRegistry");
  const vaspRegistry = await VaspRegistry.deploy();
  await vaspRegistry.waitForDeployment();

  const verifier = await (await ethers.getContractFactory("Groth16Verifier")).deploy();
  await verifier.waitForDeployment();
  const AgentPayPayment = await ethers.getContractFactory("ProofRequiredPayment");
  const agentPayPayment = await AgentPayPayment.deploy(
    await delegationRegistry.getAddress(),
    await vaspRegistry.getAddress(), verifier.target
  );
  await agentPayPayment.waitForDeployment();

  await (await delegationRegistry.setPaymentContract(await agentPayPayment.getAddress())).wait();

  const vaspAId = ethers.id("VASP-A");
  const vaspBId = ethers.id("VASP-B");
  await (await vaspRegistry.registerVasp(vaspAId, signers[13].address)).wait();
  await (await vaspRegistry.registerVasp(vaspBId, signers[14].address)).wait();

  const { enroll, directory } = require("../src/compliance");
  const a = await enroll(testAccounts.filter(account => account.roles.includes("PRINCIPAL")));
  const b = await enroll(testAccounts.filter(account => account.roles.includes("RECIPIENT")));
  for (const [id, tree] of [[vaspAId, a], [vaspBId, b]]) {
    await (await vaspRegistry.updateCustomerRoot(id, ethers.toBeHex(BigInt(tree.root), 32))).wait();
  }
  const deploymentId = randomUUID();
  fs.mkdirSync(directory, {recursive:true});
  fs.writeFileSync(path.join(directory, deploymentId + ".json"), JSON.stringify([a,b]), {mode: 0o600});
  const addresses = {
    complianceVerifier: verifier.target,
    scheme: "v1",
    deploymentId,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    deployer: deployer.address,
    authorizedAgent: agent.address,
    token: await token.getAddress(),
    paymentRegistry: await legacyRegistry.getAddress(),
    delegationRegistry: await delegationRegistry.getAddress(),
    vaspRegistry: await vaspRegistry.getAddress(),
    agentPayPayment: await agentPayPayment.getAddress(),
    merchantIndex: 12,
    intermediaryVasp: {vaspId:ethers.id("VASP-INTERMEDIARY"),vaspName:"VASP-INTERMEDIARY"},
    vaspA: { label: "VASP-A", vaspId: vaspAId, signer: signers[13].address, signerIndex: 13 },
    vaspB: { label: "VASP-B", vaspId: vaspBId, signer: signers[14].address, signerIndex: 14 },
    testAccounts
  };

  if (writeDeployment) fs.writeFileSync(
    process.env.DEPLOYMENTS_PATH || path.join(__dirname, "..", "deployments.json"),
    `${JSON.stringify(addresses, null, 2)}\n`
  );
  return addresses;
}

module.exports = main;
if (require.main === module) main().then(console.log).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
