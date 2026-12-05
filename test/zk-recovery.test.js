const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {Readable} = require("node:stream");
const {ethers} = require("hardhat");
const deploy = require("../scripts/deploy-v1");
const {createApi} = require("../src/server");
const {principalRequest} = require("../src/principal-request");
const {signMandate} = require("../src/protocol-v1");
const {check} = require("../examples/receipt-consumer");

describe("Proof-required fault evidence",function(){
  this.timeout(60000);
  it("recovers the original exchange and records debit, binding and revocation outcomes",async ()=>{
    const d = await deploy({writeDeployment:false});
    const folder = fs.mkdtempSync(path.join(os.tmpdir(),"agentpay-fault-"));
    const statePath = path.join(folder,"state.json");
    const hooks = {};
    const args = {provider:ethers.provider,deployments:d,statePath,hooks};
    let api = await createApi(args);
    async function call(method,url,body,key) {
      const json = JSON.stringify(body,(_,v)=>typeof v==="bigint"?String(v):v);
      const req = Object.assign(Readable.from(json?[Buffer.from(json)]:[]),{method,url,headers:{"idempotency-key":key}});
      const res = {};
      await api(req,{writeHead(code){res.code=code;},end(raw){res.body=JSON.parse(raw);}});
      return res;
    }
    const principal = (await ethers.getSigners())[1];
    const registry = await ethers.getContractAt("DelegationRegistry",d.delegationRegistry,principal);
    const payment = await ethers.getContractAt("ProofRequiredPayment",d.agentPayPayment);
    const token = await ethers.getContractAt("TestToken",d.token,principal);
    assert.deepEqual(principalRequest(d,1).recipients,
      d.testAccounts.filter(account => account.roles.includes("RECIPIENT")).map(account => account.address));
    const {mandate,recipients} = principalRequest(d,1,undefined,{restricted:true});
    const signature = await signMandate(principal,d.delegationRegistry,mandate);
    const registered = await call("POST","/api/v1/mandates",{principalIndex:1,mandate,recipients,signature});
    await (await token.approve(payment.target,100000000n)).wait();
    const url = "/api/v1/resource";
    const read = ()=>JSON.parse(fs.readFileSync(statePath));
    const rows = [];
    let revocationMs;
    try {
      for (const scenario of ["lost-ack","proof-interruption","over-limit","blocked-recipient","altered-amount","altered-recipient","transfer-failure","revoked-after-ack"]) {
        const recovered = ["lost-ack","proof-interruption"].includes(scenario);
        const before = await token.balanceOf(principal.address);
        const day = await registry.dayOf((await ethers.provider.getBlock("latest")).timestamp);
        const budget = ()=>registry.dailySpent(registered.body.mandateHash,day);
        const spent = await budget();
        const route = scenario==="over-limit" ? url+"?resource=extended-report&amount=26" :
          scenario==="blocked-recipient" ? url+"?resource=research-report&recipientIndex=4&testBlockedRecipient=1" : url;
        let saved;
        if (recovered) {
          const hook = scenario==="lost-ack"?"afterVaspReceive":"afterComplianceProof";
          hooks[hook] = ()=>{throw Error("Injected interruption");};
          await assert.rejects(call("GET",route,null,scenario),/Injected interruption/);
          saved = read().v1Drafts[ethers.id(scenario)];
          assert.ok(read().v1VaspReceipts[saved.message.messageId]);
          delete hooks[hook];
          api = await createApi(args);
        }
        const quote = await call("GET",route,null,scenario);
        assert.equal(quote.code,402);
        const pkg = quote.body;
        if (saved) {
          assert.equal(pkg.messageId,saved.message.messageId);
          assert.equal(pkg.paymentId,saved.paymentId);
          assert.equal(pkg.travelRulePayloadHash,"0x"+saved.message.hash);
        }
        if (scenario==="revoked-after-ack") {
          const start = performance.now();
          await (await registry.revokeMandate(pkg.mandateHash)).wait();
          assert.equal(await registry.isMandateActive(pkg.mandateHash),false);
          const cached = await call("GET",route,null,scenario);
          assert.equal(cached.code,403);
          assert.equal(cached.body.error,"INACTIVE_MANDATE");
          await assert.rejects(call("GET",route,null,"after-revocation"),/Active principal-signed mandate required/);
          revocationMs = performance.now()-start;
        }
        const submitted = structuredClone(pkg);
        if (scenario==="altered-amount") submitted.intent.amount="1000000";
        if (scenario==="altered-recipient") submitted.intent.payee=d.testAccounts[4].address;
        if (scenario==="transfer-failure")
          await (await token.transfer(d.deployer,before)).wait();
        const result = await call("POST","/api/v1/settle",submitted);
        assert.equal(result.code,recovered?201:422);
        if (recovered) {
          await call("POST","/api/v1/settle",pkg);
          assert.equal((await check(pkg,d,ethers.provider)).verified,true);
          await assert.rejects(check({...pkg,travelRulePayloadHash:ethers.ZeroHash},d,ethers.provider),/mismatch/);
        }
        if (scenario==="transfer-failure")
          await (await token.connect(await ethers.getSigner(d.deployer)).transfer(principal.address,before)).wait();
        const events = await payment.queryFilter(payment.filters.PaymentSettled(pkg.paymentId));
        const record = await payment.payment(pkg.paymentId);
        const wrongBinding = events.length>0 && (record.travelRulePayloadHash!==pkg.travelRulePayloadHash ||
          record.mandateHash!==pkg.mandateHash || record.transactionReference!==pkg.paymentId);
        const debit = before-await token.balanceOf(principal.address);
        assert.equal(debit,recovered?2000000n:0n);
        assert.equal(await budget()-spent,debit);
        assert.equal(events.length,recovered?1:0);
        assert.equal(wrongBinding,false);
        const audit = (await call("GET","/api/v1/audit/"+pkg.paymentId)).body;
        assert.equal(audit.status,recovered?"SETTLED":"REJECTED");
        assert.equal(audit.mandateHash,pkg.mandateHash);
        assert.equal(audit.messageId,pkg.messageId);
        assert.equal(audit.travelRulePayloadHash,pkg.travelRulePayloadHash);
        assert.ok(audit.acknowledgedAt);
        if (!recovered) assert.ok(audit.attempts.at(-1).reason);
        assert.equal(audit.ivmsPayload,undefined);
        rows.push({scenario, paymentId:pkg.paymentId,messageId:pkg.messageId,payloadHash:pkg.travelRulePayloadHash,
          mandateHash:pkg.mandateHash,acknowledgedAt:read().v1VaspReceipts[pkg.messageId].payload.receivedAt,httpStatus:result.code,events:events.length,txHash:events[0]?.transactionHash || null,
          debit:String(debit),budgetChange:String(await budget()-spent),wrongBinding,recovered});
      }
      if (process.env.FAULT_REPORT) {
        const summary = {recoverySuccess:rows.filter(r=>r.recovered && r.events===1).length,
          duplicatePayments:rows.filter(r=>r.events>1).length,wrongBindings:rows.filter(r=>r.wrongBinding).length,
          unauthorizedPayments:rows.filter(r=>!r.recovered && r.events>0).length,
          unresolved:rows.filter(r=>![201,422].includes(r.httpStatus)).length,revocationMs};
        fs.writeFileSync(process.env.FAULT_REPORT,JSON.stringify({summary,rows},null,2)+"\n");
      }
    } finally { fs.rmSync(folder,{recursive:true,force:true}); }
  });
});
