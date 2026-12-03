// Run locally as the synthetic principal before asking the agent to buy a resource.
const { ethers } = require("hardhat");
const deployments = require("../deployments.json");
const { signMandate } = require("../src/protocol-v1");
async function main() {
  const principalIndex = Number(process.env.PRINCIPAL_INDEX || 1);
  const principal = await ethers.getSigner(deployments.testAccounts.find(a => a.index === principalIndex).address);
  const {mandate,recipients} = require("../src/principal-request").principalRequest(deployments,principalIndex);
  const signature = await signMandate(principal, deployments.delegationRegistry, mandate);
  const token = await ethers.getContractAt("TestToken", deployments.token, principal);
  await (await token.approve(deployments.agentPayPayment, mandate.dailyLimit)).wait();
  const response = await fetch("http://127.0.0.1:3000/api/v1/mandates", {method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify({principalIndex,mandate,signature,recipients},
      (_,v) => typeof v === "bigint" ? v.toString() : v)});
  if (!response.ok) throw Error(await response.text());
  console.log(await response.json());
}
main().catch(error => { console.error(error); process.exitCode = 1; });
