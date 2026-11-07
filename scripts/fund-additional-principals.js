const { ethers } = require("hardhat");
const fs = require("node:fs");
const path = require("node:path");
const { TEST_ACCOUNT_DEFINITIONS } = require("../src/test-accounts");

async function main() {
  const deployments = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments.json"), "utf8"));
  const [funder] = await ethers.getSigners();
  const token = new ethers.Contract(
    deployments.token,
    ["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"],
    funder
  );
  const targetBalance = ethers.parseUnits("100", 6);
  const principalIndices = TEST_ACCOUNT_DEFINITIONS
    .filter((account) => account.roles.includes("PRINCIPAL"))
    .map((account) => account.index);

  for (const index of principalIndices) {
    const signer = (await ethers.getSigners())[index];
    const currentBalance = await token.balanceOf(signer.address);
    if (currentBalance < targetBalance) {
      await (await token.transfer(signer.address, targetBalance - currentBalance)).wait();
    }
    console.log(`${signer.address} | ${ethers.formatUnits(await token.balanceOf(signer.address), 6)} pUSD`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
