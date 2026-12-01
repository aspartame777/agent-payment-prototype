const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { createVaspService } = require("../src/vasp-service");
const { createKeys } = require("../src/travel-rule");
const { buildIvmsPayload } = require("../src/ivms101");

function request(method, url, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body || {}))]);
  Object.assign(req, { method, url });
  const result = {};
  const res = {
    writeHead(status) { result.status = status; },
    end(data) { result.body = JSON.parse(data); }
  };
  return { req, res, result };
}

describe("VASP service transport", function () {
  it("prepares a message, returns an acknowledgement, and serves the receipt", async function () {
    const keys = createKeys();
    const receipts = {};
    const service = createVaspService({ keys, receipts, seenMessageIds: [] });
    const ivmsPayload = buildIvmsPayload({
      originator: { name: "Harper Wells", accountRef: "0x1", address: "0x1" },
      beneficiary: { name: "Finley Rhodes", accountRef: "0x2", address: "0x2" },
      originatingVasp: { vaspId: "0x1111", vaspName: "VASP-A" },
      beneficiaryVasp: { vaspId: "0x2222", vaspName: "VASP-B" },
      transaction: { transactionReference: "0x3333", asset: "0x4444", amount: "2000000", timestamp: "2026-12-01T00:00:00.000Z" },
      agent: { agentId: "0x5555", taskId: "task-1", mandateVersion: "0x6666" }
    });

    const prepare = request("POST", "/vasp-a/prepare", ivmsPayload);
    await service.handle(prepare.req, prepare.res);
    assert.equal(prepare.result.status, 200);
    const message = prepare.result.body;
    assert.ok(message.hash);

    const receive = request("POST", "/vasp-b/receive", {
      ...message.encryptedPayload,
      signature: message.signature
    });
    await service.handle(receive.req, receive.res);
    assert.equal(receive.result.status, 200);
    assert.equal(receive.result.body.payload.accepted, true);

    const receipt = request("GET", `/vasp-b/receipt/${message.messageId}`);
    await service.handle(receipt.req, receipt.res);
    assert.equal(receipt.result.status, 200);
    assert.equal(receipt.result.body.payload.messageId, message.messageId);
  });
});
