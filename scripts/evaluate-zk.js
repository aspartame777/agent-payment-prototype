const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { ethers } = require("hardhat");
const deploy = require("./deploy-v1");
const { StateStore } = require("../src/state-store");
const { createV1Payments } = require("../src/payments-v1");
const { makeMandate, signMandate } = require("../src/protocol-v1");

async function main() {
  if (require("hardhat").network.name !== "hardhat") throw Error("Use the isolated Hardhat network");
  const principal = (await ethers.getSigners())[1];
  const out = path.join(__dirname, "../reports");
  const archive = path.join(out,"runs",new Date().toISOString().replace(/:/g,"-"));
  fs.mkdirSync(archive,{recursive:true});
  const all = [];
  for (let round = 1; round <= 3; round++) {
    const d = await deploy({writeDeployment:false});
    const store = new StateStore(path.join(__dirname,"../data", d.deploymentId + "-benchmark.json"));
    let measurement;
    const args = {deployments:d, provider:ethers.provider, stateStore:store,observe:m=>Object.assign(measurement,m)};
    const verifier = await ethers.getContractAt("Groth16Verifier",d.complianceVerifier);
    const v1 = await createV1Payments(args);
    const now = (await ethers.provider.getBlock("latest")).timestamp;
    const mandate = makeMandate({principal:principal.address, agent:d.authorizedAgent, token:d.token,
      perTransactionLimit:25000000n, dailyLimit:100000000n, validFrom:now-60, validUntil:now+3600, nonce:round,
      recipients:d.testAccounts.filter(a=>a.roles.includes("RECIPIENT")).map(a=>a.address)});
    await v1.acceptMandate(1, JSON.parse(JSON.stringify(mandate, (_,v)=>typeof v==="bigint"?v.toString():v)),
      await signMandate(principal,d.delegationRegistry,mandate));
    const token = await ethers.getContractAt("TestToken", d.token, principal);
    await (await token.approve(d.agentPayPayment, mandate.dailyLimit)).wait();
    const directRegistry = await (await ethers.getContractFactory("DelegationRegistry")).deploy();
    const direct = await (await ethers.getContractFactory("DirectBenchmark")).deploy(directRegistry.target);
    await (await directRegistry.setPaymentContract(direct.target)).wait();
    const recipients = require("../src/protocol-v1").sortAddresses(d.testAccounts
      .filter(a => a.roles.includes("RECIPIENT")).map(a => a.address));
    await (await directRegistry.registerMandate(mandate, recipients,
      await signMandate(principal,directRegistry.target,mandate))).wait();
    await (await token.approve(direct.target,mandate.dailyLimit)).wait();
    const agent = await ethers.getSigner(d.authorizedAgent);
    const authorization = await directRegistry.hashMandate(mandate);
    async function measureDirect(i) {
      const start = performance.now();
      const tx = await direct.connect(agent).pay(authorization,d.testAccounts[3].address,1000000n,ethers.toBeHex(i+1,32));
      const receipt = await tx.wait();
      return {directMs:performance.now()-start,directGas:Number(receipt.gasUsed)};
    }
    const samples = [];
    for (let i = 0; i < 30; i++) {
      measurement = {};
      const signStart = performance.now();
      const signature = await signMandate(principal,d.delegationRegistry,mandate);
      measurement.mandateSignMs = performance.now()-signStart;
      const verifyStart = performance.now();
      assert.equal(ethers.verifyTypedData({name:"AgentPay",version:"1",chainId:d.chainId,verifyingContract:d.delegationRegistry},
        {DelegationMandate:require("../src/protocol-v1").TYPES.DelegationMandate},mandate,signature),principal.address);
      measurement.mandateVerifyMs = performance.now()-verifyStart;
      if (i % 2 === 0) Object.assign(measurement,await measureDirect(i));
      const start = performance.now();
      const pkg = await v1.issue({principalIndex:1, recipientIndex:3, amount:1, resourceHash:ethers.id("premium-report"),invoiceNonce:i+1,requestKey:ethers.id("benchmark-"+i)});
      const issued = performance.now();
      const decoded = ethers.AbiCoder.defaultAbiCoder().decode(require("../src/compliance").proofTypes,pkg.complianceProof);
      const inputs = decoded.toArray(true).slice(0,4);
      const verifyProofStart = performance.now();
      assert.equal(await verifier.verifyProof(...inputs),true);
      measurement.verifyProofCallMs = performance.now()-verifyProofStart;
      measurement.verifyProofGasEstimate = Number(await verifier.verifyProof.estimateGas(...inputs));
      if (i === 0) {
        await assert.rejects(v1.settle({...pkg, complianceProof:"0x"}));
        const bad = ethers.getBytes(pkg.complianceProof);
        bad[0] ^= 1;
        await assert.rejects(v1.settle({...pkg,complianceProof:ethers.hexlify(bad)}));
      }
      const before = await token.balanceOf(principal.address);
      const submit = performance.now();
      await v1.settle(pkg);
      const settled = performance.now();
      const restarted = i === 0 ? await createV1Payments({...args,stateStore:new StateStore(store.filename)}) : v1;
      await restarted.settle(pkg);
      assert.equal(before - await token.balanceOf(principal.address), 1000000n);
      const receipt = await v1.receipt(pkg.paymentId);
      assert.equal(receipt.travelRulePayloadHash, pkg.travelRulePayloadHash);
      assert.equal(receipt.complianceProofHash, ethers.keccak256(pkg.complianceProof));
      const [event] = await v1.payment.queryFilter(v1.payment.filters.PaymentSettled(pkg.paymentId));
      const tx = await ethers.provider.getTransactionReceipt(event.transactionHash);
      if (i % 2 === 1) Object.assign(measurement,await measureDirect(i));
      measurement.fullMs = issued-start + settled-submit;
      samples.push({...measurement,sample:i+1,paymentId:pkg.paymentId,issueAndProveMs:issued-start,settleMs:settled-submit,
        settlementGas:Number(tx.gasUsed),proofEnvelopeBytes:ethers.dataLength(pkg.complianceProof),debits:1,payloadHash:pkg.travelRulePayloadHash});
    }
    all.push(...samples);
    const filename = "zk-round-"+round+".json";
    for (const dir of [out,archive]) fs.writeFileSync(path.join(dir,filename),JSON.stringify(samples,null,2)+"\n");
  }
  const rows = [
    ["Direct payment","directMs","ms"],["Direct payment","directGas","gas"],["Full payment","fullMs","ms"],
    ["Mandate signing","mandateSignMs","ms"],["Mandate verification","mandateVerifyMs","ms"],["Encrypted exchange","exchangeMs","ms"],
    ["VASP message and acknowledgement","vaspWireBytes","bytes"],["Groth16 proof generation","proveMs","ms"],
    ["Independent verifier call","verifyProofCallMs","ms"],["Independent verifier call estimate","verifyProofGasEstimate","gas"],
    ["Quote and proof generation","issueAndProveMs","ms"],["Settlement and confirmation","settleMs","ms"],
    ["Full settlement transaction","settlementGas","gas"],["Proof envelope","proofEnvelopeBytes","bytes"]
  ];
  const table = rows.map(([name,field,unit])=>{
    const values = all.map(row=>row[field]).sort((a,b)=>a-b);
    const median = (values[44]+values[45])/2;
    const p95 = values[Math.ceil(values.length * 0.95)-1];
    return "| "+[name,unit,Number(median.toFixed(3)),Number(p95.toFixed(3))].join(" | ")+" |";
  });
  const report = ["# AgentPay Proof-Required Evaluation","",
    "Three independent local Hardhat deployments, each with 30 distinct invoices. The run recorded 90 settlements and retried each payment once, checking the principal balance, payment reference, and evidence hash.",
    "Both arms used separate instances of the same authorization registry, identical signed mandate terms, the same agent, recipient, token, and sequential 1 pUSD workload. The direct arm consumed authorization and transferred tokens only; VASP bytes were zero. The full arm included quoting, persistence, proof generation, and settlement. HTTP round-trip time was excluded.",
    "The table summarizes 90 observations. P95 uses the nearest-rank method. Latency includes local runtime and node overhead. Independent verifier calls and settlement were timed separately; settlement includes on-chain verifier execution.",
    "","| Metric | Unit | Median | P95 |","| --- | --- | ---: | ---: |",...table,"",
    "Before the first valid settlement in each round, the test submitted an empty proof and a damaged proof. State was reloaded after settlement. Run npm run test:restart to reproduce API interruption and recovery.",
    "","[Round 1](zk-round-1.json) · [Round 2](zk-round-2.json) · [Round 3](zk-round-3.json)",""].join("\n");
  for (const dir of [out,archive]) fs.writeFileSync(path.join(dir,"zk-evaluation.md"),report);

}
main().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1);});
