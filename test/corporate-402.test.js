const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {Readable} = require("node:stream");
const {ethers} = require("hardhat");
const deploy = require("../scripts/deploy-v1");
const {createApi} = require("../src/server");
const {createVaspPair} = require("../src/travel-rule");
const {signMandate} = require("../src/protocol-v1");
const {verifySettlement} = require("../verifier/agentpay-verify");

describe("Corporate 402 between two VASPs", function () {
  this.timeout(60000);
  it("recovers a lost beneficiary ACK and settles the original corporate invoice once", async () => {
    const deployment = await deploy({writeDeployment:false});
    const directory = fs.mkdtempSync(path.join(os.tmpdir(),"agentpay-corporate-"));
    const statePath = path.join(directory,"state.json");
    const hooks = {};
    const apiArgs = {deployments:deployment, provider:ethers.provider, statePath, hooks};
    const readState = () => JSON.parse(fs.readFileSync(statePath));
    let api;
    async function request(method, url, body, key) {
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
      Object.assign(req,{method,url,headers:{"idempotency-key":key}});
      const response = {};
      await api(req,{
        writeHead(status){response.status = status;},
        end(raw){response.body = JSON.parse(raw);}
      });
      return response;
    }
    try {
      api = await createApi(apiArgs);
      const company = (await ethers.getSigners())[10];
      const principalIndex = 10;
      const draft = (await request("GET","/api/v1/mandates?principalIndex=10")).body;
      await (await company.sendTransaction(draft.approve)).wait();
      const signature = await signMandate(company,deployment.delegationRegistry,draft.mandate);
      const registration = await request("POST","/api/v1/mandates",{
        principalIndex, mandate:draft.mandate, recipients:draft.recipients, signature
      });
      assert.equal(registration.status,200);
      const resource = "/api/v1/resource?principalIndex=10";
      const key = "corporate-direct";
      const quote = () => request("GET",resource,null,key);

      hooks.afterVaspReceive = () => { throw Error("Beneficiary ACK lost"); };
      await assert.rejects(quote(),/ACK lost/);
      const interrupted = readState();
      const original = interrupted.v1Drafts[ethers.id(key)].message;
      const messageId = original.messageId;
      const beneficiaryAck = interrupted.v1VaspReceipts[messageId];
      assert.ok(beneficiaryAck);
      delete hooks.afterVaspReceive;
      api = await createApi(apiArgs);
      const {status,body:pkg} = await quote();
      assert.equal(status,402);
      assert.equal(pkg.messageId,messageId);
      assert.equal(pkg.travelRulePayloadHash,"0x"+original.hash);
      assert.equal(pkg.ivmsPayload,undefined);
      const stored = readState();
      assert.equal(stored.v1Relay,undefined);
      assert.deepEqual(stored.v1VaspReceipts[messageId],beneficiaryAck);
      const pair = createVaspPair({keys:stored.v1VaspKeys});
      assert.equal(pair.verifyAcknowledgement(beneficiaryAck),true);
      assert.equal(beneficiaryAck.payload.hash,original.hash);
      const {payload} = pair.verifyEnvelope({...original.encryptedPayload,signature:original.signature});
      assert.equal(payload.intermediaryVasp,undefined);
      assert.equal(payload.ivms101.transferPath,undefined);
      const identity = payload.ivms101.originator.originatorPerson[0].legalPerson;
      assert.equal(identity.name.nameIdentifier[0].legalPersonName,"Example Commerce Limited");

      const token = await ethers.getContractAt("TestToken",deployment.token);
      const before = await token.balanceOf(company.address);
      const recipientBefore = await token.balanceOf(pkg.intent.payee);
      for (let attempt=0; attempt<2; attempt++) {
        const result = await request("POST","/api/v1/settle",pkg);
        assert.equal(result.status,201);
        assert.equal(result.body.receipt.travelRulePayloadHash,pkg.travelRulePayloadHash);
      }
      assert.equal(before-await token.balanceOf(company.address),2000000n);
      assert.equal(await token.balanceOf(pkg.intent.payee)-recipientBefore,2000000n);
      assert.equal((await verifySettlement(stored.v1Evidence[pkg.paymentId],deployment,ethers.provider)).proofVerifiedOnChain,true);
      const audit = await request("GET","/api/v1/audit/"+pkg.paymentId);
      assert.equal(audit.body.status,"SETTLED");
      assert.equal(audit.body.intermediaryAcknowledgement,undefined);
      assert.equal(audit.body.acknowledgedAt,beneficiaryAck.payload.receivedAt);
      assert.equal((await request("GET",resource+"&paymentId="+pkg.paymentId)).status,200);
      const oldQuote = await request("GET",resource,null,"before-replacement");
      assert.equal(oldQuote.status,402);
      const replacement = (await request("GET","/api/v1/mandates?principalIndex=10")).body;
      const replacementSignature = await signMandate(company,deployment.delegationRegistry,replacement.mandate);
      const renewed = await request("POST","/api/v1/mandates",{
        principalIndex, mandate:replacement.mandate, recipients:replacement.recipients, signature:replacementSignature
      });
      assert.equal(renewed.status,200);
      assert.notEqual(renewed.body.mandateHash,pkg.mandateHash);
      const rejected = await request("POST","/api/v1/settle",oldQuote.body);
      assert.equal(rejected.status,422);
      assert.equal(rejected.body.reason,"MandateAlreadyRevoked");
      assert.equal((await request("GET",resource,null,"before-replacement")).status,403);
      assert.equal((await request("GET",resource+"&paymentId="+pkg.paymentId)).status,200);
    } finally {
      fs.rmSync(directory,{recursive:true,force:true});
    }
  });
});
