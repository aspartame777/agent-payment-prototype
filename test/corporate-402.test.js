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

describe("Corporate 402 with intermediary VASP", function () {
  this.timeout(60000);
  it("recovers both relay legs and settles the original corporate invoice once", async () => {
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
      const key = "corporate-relay";
      const quote = () => request("GET",resource,null,key);

      hooks.beforeVaspRelayForward = () => { throw Error("Intermediary stopped before forwarding"); };
      await assert.rejects(quote(),/stopped before forwarding/);
      const interrupted = readState();
      const original = interrupted.v1Drafts[ethers.id(key)].message;
      const messageId = original.messageId;
      assert.ok(interrupted.v1Relay.incomingReceipts[messageId]);
      assert.ok(interrupted.v1Relay.forwarded[messageId]);
      assert.equal(interrupted.v1Relay.outgoingReceipts[messageId],undefined);

      delete hooks.beforeVaspRelayForward;
      hooks.afterVaspRelayReceive = () => { throw Error("Beneficiary ACK lost"); };
      api = await createApi(apiArgs);
      await assert.rejects(quote(),/ACK lost/);
      const received = readState();
      assert.ok(received.v1Relay.outgoingReceipts[messageId]);

      delete hooks.afterVaspRelayReceive;
      api = await createApi(apiArgs);
      const {status,body:pkg} = await quote();
      assert.equal(status,402);
      assert.equal(pkg.messageId,messageId);
      assert.equal(pkg.travelRulePayloadHash,"0x"+original.hash);
      assert.equal(pkg.ivmsPayload,undefined);
      const stored = readState();
      const relay = stored.v1Relay;
      assert.deepEqual(relay.forwarded[messageId],interrupted.v1Relay.forwarded[messageId]);
      assert.deepEqual(relay.incomingReceipts[messageId],interrupted.v1Relay.incomingReceipts[messageId]);
      assert.deepEqual(relay.outgoingReceipts[messageId],received.v1Relay.outgoingReceipts[messageId]);
      for (const [keys,receipt] of [[relay.incomingKeys,relay.incomingReceipts[messageId]],
        [relay.outgoingKeys,relay.outgoingReceipts[messageId]]]) {
        assert.equal(createVaspPair({keys}).verifyAcknowledgement(receipt),true);
        assert.equal(receipt.payload.hash,original.hash);
      }
      const forwarded = createVaspPair({keys:relay.outgoingKeys}).verifyEnvelope(relay.forwarded[messageId]).payload;
      const identity = forwarded.ivms101.originator.originatorPerson[0].legalPerson;
      assert.equal(identity.name.nameIdentifier[0].legalPersonName,"Example Commerce Limited");
      assert.equal(forwarded.ivms101.transferPath.transferPath[0].sequence,0);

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
      assert.equal(audit.body.intermediaryAcknowledgement.payloadHash,pkg.travelRulePayloadHash);
      assert.ok(audit.body.acknowledgedAt);
      assert.equal((await request("GET",resource+"&paymentId="+pkg.paymentId)).status,200);
    } finally {
      fs.rmSync(directory,{recursive:true,force:true});
    }
  });
});
