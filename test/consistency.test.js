const assert = require("node:assert/strict");
const { fixture, faultCases } = require("../scripts/experiment");

describe("Payment consistency from API request to settlement", function () {
  it("preserves authorization, message binding, budget and at-most-once settlement across faults", async function () {
    const rows = await faultCases();
    for (const r of rows) {
      assert.equal(r.finalStatus, r.shouldPay ? "CONFIRMED" : "REJECTED", JSON.stringify(r));
      assert.equal(r.payments, Number(r.shouldPay), r.scenario);
      assert.equal(r.incorrectBindings, 0, r.scenario);
      assert.equal(r.balanceDeltaUnits, r.shouldPay ? "1000000" : "0", r.scenario);
      assert.equal(r.dailySpendDelta, Number(r.shouldPay), r.scenario);
    }
    const ack = rows.find(r => r.scenario === "lost-ack-restart");
    assert.equal(ack.firstStatus, "RESERVED");
    assert.equal(ack.ackRestored, true);
    assert.equal(rows.find(r => r.scenario === "lost-broadcast-response").firstStatus, "UNKNOWN");
    assert.equal(rows.find(r => r.scenario === "revoked-after-ack").reason, "AUTH_REVOKED");
  });
  it("reserves once when a second request arrives during acknowledgement", async function () {
    const f = await fixture();
    let signalReady, resume;
    const ready = new Promise(resolve => { signalReady = resolve; });
    const gate = new Promise(resolve => { resume = resolve; });
    f.hooks.afterAck = async () => { signalReady(); await gate; };
    try {
      const key = "concurrent-retry";
      const original = f.pay(key, 25);
      await ready;
      assert.equal((await f.pay(key, 25)).http, 202);
      assert.equal((await f.pay(key, 24)).http, 409);
      resume();
      const { body } = await original;
      assert.equal(body.status, "CONFIRMED");
      assert.equal((await f.registry.queryFilter(f.registry.filters.PaymentRecorded(body.chainPaymentId))).length, 1);
      assert.deepEqual(Object.values(f.snapshot().spentByDay), [25]);
    } finally { resume(); f.close(); }
  });
  it("rejects precision errors before allocating an ID and resolves audit by either ID", async function () {
    const f = await fixture();
    try {
      const key = "precision-and-audit";
      assert.equal((await f.pay(key, 1.0000001)).http, 400);
      assert.equal((await f.call("GET", "/payment-requests/" + key)).http, 404);
      const { body: result } = await f.pay(key, 1, 4);
      assert.equal(result.status, "CONFIRMED");
      const audit = (await f.call("GET", "/audit/" + result.chainPaymentId)).body;
      assert.deepEqual(audit, (await f.call("GET", "/audit/" + result.paymentId)).body);
      assert.equal(audit.evidence.payload.recipientRef, f.other.address);
    } finally { f.close(); }
  });
});
