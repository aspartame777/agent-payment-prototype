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
    ["直接支付","directMs","ms"],["直接支付","directGas","gas"],["完整支付","fullMs","ms"],
    ["委托签名","mandateSignMs","ms"],["委托验签","mandateVerifyMs","ms"],["加密交换","exchangeMs","ms"],
    ["VASP 消息与回执","vaspWireBytes","bytes"],["Groth16 证明生成","proveMs","ms"],
    ["独立 verifier 调用","verifyProofCallMs","ms"],["独立 verifier 调用估算","verifyProofGasEstimate","gas"],
    ["生成报价与证明","issueAndProveMs","ms"],["结算并等待确认","settleMs","ms"],
    ["完整结算交易","settlementGas","gas"],["证明信封","proofEnvelopeBytes","bytes"]
  ];
  const table = rows.map(([name,field,unit])=>{
    const values = all.map(row=>row[field]).sort((a,b)=>a-b);
    const median = (values[44]+values[45])/2;
    const p95 = values[Math.ceil(values.length * 0.95)-1];
    return "| "+[name,unit,Number(median.toFixed(3)),Number(p95.toFixed(3))].join(" | ")+" |";
  });
  const report = ["# AgentPay 证明版评测","",
    "3 次独立本地 Hardhat 部署，每轮 30 个不同发票。共 90 笔结算，每笔重试一次，逐笔检查本金余额变化、付款引用和证据哈希。",
    "两组使用独立的同款授权注册合约、相同签名授权条款、代理、收款人、代币和每笔 1 pUSD 的模块级顺序负载，交替先后顺序。直接组仅消费授权并转账，VASP 字节数为零。完整组计入报价、持久化、证明及结算；HTTP 往返不计入。",
    "下表汇总 90 次观测。P95 使用最近秩。耗时包含本地运行时和节点开销。独立验签调用与结算分别计时，结算交易已包含合约验签。",
    "","| 指标 | 单位 | 中位数 | P95 |","| --- | --- | ---: | ---: |",...table,"",
    "每轮首笔在有效结算前测试空证明和损坏证明，结算后重新加载状态。另可运行 npm run test:restart 复现 API 进程中断和恢复。",
    "","[第一轮](zk-round-1.json) · [第二轮](zk-round-2.json) · [第三轮](zk-round-3.json)",""].join("\n");
  for (const dir of [out,archive]) fs.writeFileSync(path.join(dir,"zk-evaluation.md"),report);

}
main().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1);});
