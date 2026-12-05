// Sign with the local Hardhat test accounts for the demo.
const { ethers } = require("hardhat");
const deployments = require("../deployments.json");
const { signMandate } = require("../src/protocol-v1");

async function main() {
  const principals = deployments.testAccounts.filter(account => account.roles.includes("PRINCIPAL"));
  const all = process.env.AUTHORIZE_ALL_PRINCIPALS === "1";
  const principalIndex = Number(process.env.PRINCIPAL_INDEX || 1);
  const accounts = all ? principals : principals.filter(account => account.index === principalIndex);
  if (!accounts.length) throw Error("Select a configured test principal");

  const base = "http://127.0.0.1:" + (process.env.PORT || 3000);
  const dashboard = await fetch(base + "/api/v1/dashboard");
  if (!dashboard.ok) throw Error("Cannot read the local payment dashboard");
  const overview = await dashboard.json();
  if (overview.chainId !== deployments.chainId || overview.paymentContract !== deployments.agentPayPayment) {
    throw Error("The local API does not match the configured deployment");
  }

  for (const account of accounts) {
    const draft = await fetch(base + "/api/v1/mandates?principalIndex=" + account.index);
    if (!draft.ok) throw Error(account.name + ": " + await draft.text());
    const {mandate, recipients, approve} = await draft.json();
    const current = overview.principalPolicies[account.index]?.recipients || [];
    if (all && overview.authorizations[account.index]?.active &&
        current.length === recipients.length && recipients.every(address => current.includes(address))) continue;

    const principal = await ethers.getSigner(account.address);
    const signature = await signMandate(principal, deployments.delegationRegistry, mandate);
    await (await principal.sendTransaction(approve)).wait();
    const response = await fetch(base + "/api/v1/mandates", {
      method: "POST",
      headers: {"content-type":"application/json"},
      body: JSON.stringify({principalIndex:account.index,mandate,signature,recipients},
        (_, value) => typeof value === "bigint" ? value.toString() : value)
    });
    if (!response.ok) throw Error(account.name + ": " + await response.text());
    console.log(account.name, await response.json());
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
