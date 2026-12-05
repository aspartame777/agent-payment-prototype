const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {Readable} = require("node:stream");
const {ethers, network} = require("hardhat");
const deploy = require("../scripts/deploy-v1");
const {createApi} = require("../src/server");
const {makeMandate, signMandate, hashPaymentIntent, messageIdHash} = require("../src/protocol-v1");
const {verifySettlement} = require("../verifier/agentpay-verify");
const {proofTypes, directory, prove} = require("../src/compliance");

async function call(api, method, url, body, key) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body || {}))]), {
    method,url,headers:{"idempotency-key":key}
  });
  let status, result;
  await api(req,{writeHead(code){status=code;},end(data){result=JSON.parse(data);}});
  return {status,body:result};
}

describe("Proof-required 402 payment", function () {
  this.timeout(60000);
  it("accepts the published interoperability vector on the generated verifier",async function() {
    if (process.env.EXPORT_ZK_VECTOR) this.skip();
    const vector = require("./vectors/zk-proof-v1.json");
    const verifier = await (await ethers.getContractFactory("Groth16Verifier")).deploy();
    const decoded = ethers.AbiCoder.defaultAbiCoder().decode(proofTypes,vector.proof).toArray(true);
    assert.deepEqual(decoded[3].map(String),vector.publicInputs);
    assert.equal(await verifier.verifyProof(...decoded.slice(0,4)),true);
  });
  it("binds identities, roots and quote, enforces authority and reconciles retries after restart", async function () {
    const d = await deploy({writeDeployment:false});
    const folder = fs.mkdtempSync(path.join(os.tmpdir(),"agentpay-proof-test-"));
    try {
      const statePath = path.join(folder,"state.json");
      const args = {provider:ethers.provider,deployments:d,statePath};
      let api = await createApi(args);
      const url = "/api/v1/resource";
      await assert.rejects(call(api,"GET",url),/principal-signed mandate/);
      const signers = await ethers.getSigners();
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      const mandate = makeMandate({principal:signers[1].address,agent:d.authorizedAgent,token:d.token,
        perTransactionLimit:25000000,dailyLimit:100000000,validFrom:now-60,validUntil:now+3600,nonce:1,
        recipients:[signers[3].address]});
      const registration = {principalIndex:1,recipients:[signers[3].address],mandate:{...mandate,perTransactionLimit:"25000000",dailyLimit:"100000000"},
        signature:await signMandate(signers[1],d.delegationRegistry,mandate)};
      await call(api,"POST","/api/v1/mandates",registration);
      const token = await ethers.getContractAt("TestToken",d.token,signers[1]);
      await (await token.approve(d.agentPayPayment,100000000n)).wait();
      const blocked = await call(api,"GET",url+"?resource=research-report&recipientIndex=4");
      assert.equal((await call(api,"POST","/api/v1/settle",blocked.body)).status,422);
      const [first, concurrent] = await Promise.all([1,2].map(()=>call(api,"GET",url,null,"invoice-one")));
      assert.equal(first.status,402);
      assert.deepEqual(concurrent.body,first.body);
      const pkg = first.body;
      assert.equal(pkg.ivmsPayload,undefined);
      const evidence = JSON.parse(fs.readFileSync(statePath)).v1Evidence[pkg.paymentId];
      const coder = ethers.AbiCoder.defaultAbiCoder();
      const [a,b,c,x,message] = coder.decode(proofTypes,pkg.complianceProof);
      const trees = JSON.parse(fs.readFileSync(path.join(directory,d.deploymentId+".json")));
      const parties = [trees[0].customers[1],trees[1].customers[3]];
      const snapshots = [[x[8],x[10]],[x[9],x[11]]];
      const invalidParty = {...parties[0],sibling:["1",...parties[0].sibling.slice(1)]};
      await assert.rejects(prove(hashPaymentIntent(pkg.intent),pkg.paymentId,pkg.intent,
        [invalidParty,parties[1]],snapshots,messageIdHash(pkg.messageId)));
      for (const index of [0,1,2,3,4,5,6,7,8,9,10,11,12]) {
        const altered = [...x];
        altered[index] += 1n;
        const bad = coder.encode(proofTypes,[a,b,c,altered,message]);
        assert.equal((await call(api,"POST","/api/v1/settle",{...pkg,complianceProof:bad})).status,422);
      }
      assert.equal((await call(api,"POST","/api/v1/settle",{...pkg,complianceProof:"0x"})).status,422);
      const before = await token.balanceOf(signers[1].address);
      const paid = await call(api,"POST","/api/v1/settle",pkg);
      assert.equal(paid.status,201);
      const contract = await ethers.getContractAt("ProofRequiredPayment",d.agentPayPayment,signers[2]);
      assert.equal(await contract.usedNullifier(x[12]),true);
      await assert.rejects(contract.settle({intent:pkg.intent,merchantSignature:pkg.merchantSignature,
        mandateHash:pkg.mandateHash,attestationA:{attestation:pkg.attestationA,signature:pkg.signatureA},
        attestationB:{attestation:pkg.attestationB,signature:pkg.signatureB},complianceProof:pkg.complianceProof}),
        /InvoiceAlreadySettled/);
      assert.equal((await verifySettlement(evidence,d,ethers.provider)).proofVerifiedOnChain,true);
      assert.equal((await verifySettlement(pkg,d,ethers.provider)).proofVerifiedOnChain,true);
      api = await createApi(args);
      assert.deepEqual((await call(api,"GET",url,null,"invoice-one")).body,pkg);
      assert.equal((await call(api,"POST","/api/v1/settle",pkg)).body.receipt.travelRulePayloadHash,pkg.travelRulePayloadHash);
      assert.equal(before - await token.balanceOf(signers[1].address),2000000n);
      assert.equal((await call(api,"GET",url+"?paymentId="+pkg.paymentId)).status,200);
      assert.equal((await call(api,"GET",url+"?resource=other&paymentId="+pkg.paymentId)).status,402);
      const stale = (await call(api,"GET",url,null,"invoice-two")).body;
      const registry = await ethers.getContractAt("VaspRegistry",d.vaspRegistry);
      await (await registry.updateCustomerRoot(d.vaspA.vaspId,ethers.toBeHex(x[8],32))).wait();
      assert.equal((await call(api,"POST","/api/v1/settle",stale)).status,422);
      await network.provider.send("evm_setNextBlockTimestamp",[Number(stale.intent.expiresAt)]);
      await network.provider.send("evm_mine");
      const expired = await call(api,"GET",url,null,"invoice-two");
      assert.equal(expired.status,410);
      assert.equal(expired.body.error,"QUOTE_EXPIRED");
      const renewed = await call(api,"GET",url,null,"invoice-three");
      assert.equal(renewed.status,402);
      assert.equal(renewed.body.mandateHash,stale.mandateHash);
      assert.notEqual(renewed.body.paymentId,stale.paymentId);
      assert.equal(Number(renewed.body.intent.expiresAt),Number(stale.intent.expiresAt)+300);
      assert.equal((await call(api,"POST","/api/v1/settle",renewed.body)).status,201);
      if (process.env.EXPORT_ZK_VECTOR) fs.writeFileSync(process.env.EXPORT_ZK_VECTOR,JSON.stringify({
        name:"valid-two-customer-membership",privateInputs:{opening:parties.map(p=>p.opening),
          sibling:parties.map(p=>p.sibling),direction:parties.map(p=>p.direction)},
        publicInputs:x.map(String),proof:pkg.complianceProof},null,2)+"\n");
    } finally {fs.rmSync(folder,{recursive:true,force:true});}
  });
});
