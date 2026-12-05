// Standalone settlement consumer. Requires ethers and a trusted deployment manifest.
const { ethers } = require("ethers");
const fs = require("node:fs");
async function check(pkg, deployment, provider) {
  if (pkg.scheme !== "agentpay-402-zk-v1" || (await provider.getNetwork()).chainId !== BigInt(deployment.chainId))
    throw Error("Wrong profile or network");
  const contract = new ethers.Contract(deployment.agentPayPayment, [
    "function verifier() view returns(address)",
    "function payment(bytes32) view returns(bytes32,bytes32,address,address,address,address,address,uint256,bytes32,bytes32,bytes32)"
  ],provider);
  const record = await contract.payment(pkg.paymentId);
  const expected = [pkg.intent.invoiceId,pkg.mandateHash,pkg.mandate.principal,pkg.mandate.agent,
    pkg.intent.merchant,pkg.intent.payee,pkg.intent.token,BigInt(pkg.intent.amount),pkg.travelRulePayloadHash,
    pkg.paymentId,ethers.keccak256(pkg.complianceProof)];
  if (expected.some((value,i)=>value !== record[i]) || pkg.intent.travelRulePayloadHash !== record[8])
    throw Error("Settlement mismatch");
  if (await contract.verifier() !== deployment.complianceVerifier) throw Error("Unexpected verifier");
  const verifier = new ethers.Contract(deployment.complianceVerifier,[
    "function verifyProof(uint256[2],uint256[2][2],uint256[2],uint256[13]) view returns(bool)"
  ],provider);
  const args = ethers.AbiCoder.defaultAbiCoder().decode(
    ["uint256[2]","uint256[2][2]","uint256[2]","uint256[13]","bytes32"],pkg.complianceProof).toArray(true);
  if (!await verifier.verifyProof(...args.slice(0,4))) throw Error("Proof rejected");
  return {paymentId:pkg.paymentId, verified:true};
}
if (require.main === module) {
  const read = p=>JSON.parse(fs.readFileSync(p,"utf8"));
  check(read(process.argv[2]),read(process.argv[3] || "deployments.json"),
    new ethers.JsonRpcProvider(process.env.RPC_URL || "http://127.0.0.1:8545"))
    .then(console.log).catch(err=>{console.error(err.message);process.exitCode=1;});
}
module.exports = {check};
