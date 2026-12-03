const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {Readable} = require("node:stream");
const {IVMS101_2023Schema} = require("ivms101");
const {createVaspService} = require("../src/vasp-service");
const {createKeys} = require("../src/travel-rule");
const {parseIvms101, validateMandatory} = require("../src/ivms101");
const {toIvms101} = require("../src/ivms101/model");

function company(name, customerIdentification) {
  return {
    legalPerson:{
      name:{nameIdentifier:[{legalPersonName:name,legalPersonNameIdentifierType:"LEGL"}]},
      countryOfRegistration:"HK",
      customerIdentification
    }
  };
}

async function post(service, url, data) {
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{method:"POST",url});
  let body;
  await service.handle(request,{
    writeHead(status){assert.equal(status,200);},
    end(result){body = JSON.parse(result);}
  });
  return body;
}

describe("IVMS101.2023 institution interchange", function () {
  it("transfers legal customers and an intermediary between separate VASP service instances", async function () {
    const keys = createKeys();
    const originator = createVaspService({keys});
    const beneficiary = createVaspService({keys});
    const standardMessage = {
      originator:{originatorPerson:[company("Example Originator Limited","CUSTOMER001")],accountNumber:["ACCOUNT001"]},
      beneficiary:{beneficiaryPerson:[company("Example Beneficiary Limited","CUSTOMER002")],accountNumber:["ACCOUNT002"]},
      originatingVASP:company("Example Sending VASP","VASP001"),
      beneficiaryVASP:company("Example Receiving VASP","VASP002"),
      transferPath:{transferPath:[{sequence:0,intermediaryVASP:company("Example Intermediary VASP","VASP003")}]}
    };
    IVMS101_2023Schema.parse(standardMessage);
    const invalid = structuredClone(standardMessage);
    invalid.transferPath.transferPath[0].sequence = 2;
    assert.equal(IVMS101_2023Schema.safeParse(invalid).success,false);

    const outbound = await post(originator,"/vasp-a/prepare",{ivms101:standardMessage});
    const wire = {...outbound.encryptedPayload,signature:outbound.signature};
    const ack = await post(beneficiary,"/vasp-b/receive",wire);
    assert.deepEqual(await post(beneficiary,"/vasp-b/receive",wire),ack);
    originator.pair.verifyBinding({...outbound,acknowledgement:ack},{ivms101:standardMessage});
    const {payload,bytes} = beneficiary.pair.verifyEnvelope(wire);
    assert.deepEqual(IVMS101_2023Schema.parse(payload.ivms101),standardMessage);
    assert.equal(ack.payload.hash,createHash("sha256").update(bytes).digest("hex"));
  });
});

describe("AgentPay IVMS101 account references", function () {
  it("preserves both customer account numbers through encrypted exchange and validates older evidence", async function () {
    const keys = createKeys();
    const sender = createVaspService({keys});
    const receiver = createVaspService({keys});
    const individual = {
      name:"Synthetic Customer", accountRef:"WALLET-NATURAL", address:"natural-address",
      customerCommitment:"1", countryOfResidence:"HK", nationalIdentification:"TEST-1",
      dateAndPlaceOfBirth:{dateOfBirth:"1990-01-01",placeOfBirth:"Hong Kong"}
    };
    const legalPerson = {
      entityType:"LEGAL_PERSON", name:"Example Company Limited", accountRef:"WALLET-COMPANY",
      address:"company-address", customerCommitment:"2", countryOfRegistration:"HK",
      customerIdentification:"TEST-COMPANY"
    };
    for (const [originator, beneficiary] of [[individual, legalPerson], [legalPerson, individual]]) {
      const fields = {
        originator, beneficiary,
        originatingVasp:{vaspId:"vasp-a",vaspName:"Originator VASP"},
        beneficiaryVasp:{vaspId:"vasp-b",vaspName:"Beneficiary VASP"},
        transaction:{transactionReference:"payment-1",asset:"pUSD",amount:"2000000",timestamp:"2026-12-02T00:00:00.000Z"},
        agent:{agentId:"agent-1",mandateVersion:"mandate-1"}
      };
      const ivms101 = toIvms101(fields);
      const outbound = await post(sender,"/vasp-a/prepare",{...fields,ivms101});
      const wire = {...outbound.encryptedPayload,signature:outbound.signature};
      const ack = await post(receiver,"/vasp-b/receive",wire);
      const {payload} = receiver.pair.verifyEnvelope(wire);
      assert.equal(ack.payload.hash,outbound.hash);
      assert.equal(validateMandatory(payload,true),true);
      const parsed = parseIvms101(payload.ivms101);
      assert.deepEqual(parsed.originator.originatorPerson[0].accountNumber,[originator.accountRef]);
      assert.deepEqual(parsed.beneficiary.beneficiaryPerson[0].accountNumber,[beneficiary.accountRef]);

      const altered = structuredClone(payload);
      altered.ivms101.beneficiary.beneficiaryPerson[0].accountNumber = ["DIFFERENT-ACCOUNT"];
      assert.throws(() => validateMandatory(altered,true),/identity binding mismatch/);
      altered.ivms101.beneficiary.beneficiaryPerson[0].accountNumber = [123];
      assert.throws(() => validateMandatory(altered,true),/Invalid IVMS101 accountNumber/);

      const legacy = toIvms101(fields,{legacy:true});
      const original = JSON.stringify(legacy);
      assert.equal(validateMandatory({...fields,ivms101:legacy},true),true);
      assert.equal(JSON.stringify(legacy),original);
    }
  });
});
