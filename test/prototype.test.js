const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPolicyEngine, PolicyError } = require("../src/policy");
const { createVaspPair } = require("../src/travel-rule");
const { StateStore } = require("../src/state-store");

describe("prototype policy and Travel Rule exchange", function () {
  const principal = "0x0000000000000000000000000000000000000001";
  const recipient = "0x0000000000000000000000000000000000000002";
  const other = "0x0000000000000000000000000000000000000003";

  it("accepts a permitted payment and rejects limits and non-whitelisted recipients", function () {
    const engine = createPolicyEngine({ dailyLimit: 5, perTransactionLimit: 3, recipients: [recipient] });
    const authorization = engine.createAuthorization(principal);
    const first = engine.check({ authorization, principal, recipient, amount: 2 });
    first.reserve();
    assert.throws(() => engine.check({ authorization, principal, recipient, amount: 4 }), (error) => error instanceof PolicyError && error.code === "TX_LIMIT_EXCEEDED");
    assert.throws(() => engine.check({ authorization, principal, recipient: other, amount: 1 }), (error) => error instanceof PolicyError && error.code === "RECIPIENT_NOT_ALLOWED");
    const second = engine.check({ authorization, principal, recipient, amount: 3 });
    second.reserve();
    assert.throws(() => engine.check({ authorization, principal, recipient, amount: 0.01 }), (error) => error instanceof PolicyError && error.code === "DAILY_LIMIT_EXCEEDED");
    engine.revoke(authorization);
    assert.throws(() => engine.check({ authorization, principal, recipient, amount: 1 }), (error) => error.code === "AUTH_REVOKED");
    assert.ok(principal);
  });

  it("releases a failed payment reservation so it does not consume the daily limit", function () {
    const engine = createPolicyEngine({ dailyLimit: 3, perTransactionLimit: 3, recipients: [recipient] });
    const authorization = engine.createAuthorization(principal);
    const failedPayment = engine.check({ authorization, principal, recipient, amount: 3 });
    failedPayment.reserve();
    failedPayment.release();
    const retry = engine.check({ authorization, principal, recipient, amount: 3 });
    assert.doesNotThrow(() => retry.reserve());
    assert.throws(() => engine.check({ authorization, principal, recipient, amount: 0.01 }), (error) => error.code === "DAILY_LIMIT_EXCEEDED");
  });

  it("rejects expired authorizations", function () {
    const engine = createPolicyEngine({ dailyLimit: 5, perTransactionLimit: 3, recipients: [recipient] });
    const authorization = engine.createAuthorization(principal, { expiresInMs: -1 });
    assert.throws(() => engine.check({ authorization, principal, recipient, amount: 1 }), (error) => error.code === "AUTH_EXPIRED");
  });

  it("isolates daily limits and authorization between principals", function () {
    const engine = createPolicyEngine({ dailyLimit: 3, perTransactionLimit: 3, recipients: [recipient] });
    const firstAuthorization = engine.createAuthorization(principal);
    const secondAuthorization = engine.createAuthorization(other);
    const firstPayment = engine.check({ authorization: firstAuthorization, principal, recipient, amount: 3 });
    firstPayment.reserve();

    assert.throws(() => engine.check({ authorization: firstAuthorization, principal, recipient, amount: 0.01 }), (error) => error.code === "DAILY_LIMIT_EXCEEDED");
    assert.doesNotThrow(() => engine.check({ authorization: secondAuthorization, principal: other, recipient, amount: 3 }));
    assert.throws(() => engine.check({ authorization: firstAuthorization, principal: other, recipient, amount: 1 }), (error) => error.code === "AUTH_PRINCIPAL_MISMATCH");
  });

  it("applies a separate recipient whitelist to each principal", function () {
    const engine = createPolicyEngine({
      dailyLimit: 10,
      perTransactionLimit: 5,
      recipients: [recipient, other],
      principalPolicies: { [principal]: { recipients: [recipient] }, [other]: { recipients: [other] } }
    });
    const authorization = engine.createAuthorization(principal);
    assert.doesNotThrow(() => engine.check({ authorization, principal, recipient, amount: 1 }));
    assert.throws(() => engine.check({ authorization, principal, recipient: other, amount: 1 }), (error) => error.code === "RECIPIENT_NOT_ALLOWED");
  });

  it("persists prototype state across store instances", function () {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpay-state-"));
    const filename = path.join(directory, "state.json");
    try {
      const store = new StateStore(filename);
      store.update((state) => {
        state.authorizations["1"] = { id: "auth-1", principal };
        state.spentByDay[`${principal}:2026-11-07`] = 2;
        state.paymentRequests["retry-key-0001"] = { status: "CONFIRMED", paymentIdText: "payment-1" };
        state.auditEvents.push({ paymentId: "payment-1", type: "CONFIRMED" });
        state.seenMessageIds.push("message-1");
      });

      const restored = new StateStore(filename).get();
      assert.equal(restored.authorizations["1"].principal, principal);
      assert.equal(restored.spentByDay[`${principal}:2026-11-07`], 2);
      assert.equal(restored.paymentRequests["retry-key-0001"].status, "CONFIRMED");
      assert.equal(restored.auditEvents[0].type, "CONFIRMED");
      assert.deepEqual(restored.seenMessageIds, ["message-1"]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("signs a synthetic Travel Rule message and rejects its replay", async function () {
    const pair = createVaspPair();
    const exchanged = await pair.exchange({ paymentId: "payment-1", principalRef: "synthetic-1", recipientRef: "synthetic-2", amount: 1, asset: "pUSD" });
    assert.match(exchanged.hash, /^[a-f0-9]{64}$/);
    assert.equal(exchanged.encryptedPayload.algorithm, "X25519-HKDF-SHA256-AES-256-GCM");
    assert.ok(Buffer.from(exchanged.encryptedPayload.ciphertext, "base64").length > 0);
    assert.equal(exchanged.acknowledgement.payload.accepted, true);
    assert.equal(pair.verifyAcknowledgement(exchanged.acknowledgement), true);
    assert.throws(() => pair.acceptDuplicate(exchanged.messageId), /Replay detected/);
  });

  it("restores the replay set after creating a new VASP process pair", async function () {
    let persistedIds = [];
    const firstPair = createVaspPair({ onSeenMessageIdsChange: (ids) => { persistedIds = ids; } });
    const exchanged = await firstPair.exchange({ paymentId: "payment-persist-replay", principalRef: "principal", recipientRef: "recipient", amount: 1, asset: "pUSD" });
    const restartedPair = createVaspPair({ seenMessageIds: persistedIds });
    assert.throws(() => restartedPair.acceptDuplicate(exchanged.messageId), /Replay detected/);
  });

  it("rejects tampered encrypted Travel Rule payloads and acknowledgements", async function () {
    const pair = createVaspPair();
    const exchanged = await pair.exchange({ paymentId: "payment-tamper", principalRef: "principal", recipientRef: "recipient", amount: 1, asset: "pUSD" });
    const tamperedCiphertext = { ...exchanged.encryptedPayload, ciphertext: `${exchanged.encryptedPayload.ciphertext.slice(0, -4)}AAAA` };
    assert.throws(() => pair.verifyEnvelope({ ...tamperedCiphertext, signature: exchanged.signature }), /Unsupported state|authentication tag|unable to authenticate/i);

    const tamperedSignature = { ...exchanged.encryptedPayload, signature: Buffer.alloc(64).toString("base64") };
    assert.throws(() => pair.verifyEnvelope(tamperedSignature), /signature verification failed/);

    const alteredAcknowledgement = {
      ...exchanged.acknowledgement,
      payload: { ...exchanged.acknowledgement.payload, accepted: false }
    };
    assert.equal(pair.verifyAcknowledgement(alteredAcknowledgement), false);
  });

  it("only allows the configured agent to execute and register a token payment", async function () {
    const [owner, agent, otherAgent, principalSigner, recipientSigner] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("TestToken", owner);
    const token = await Token.deploy(ethers.parseUnits("100", 6));
    const Registry = await ethers.getContractFactory("PaymentRegistry", owner);
    const registry = await Registry.deploy(agent.address);
    const paymentId = ethers.id("contract-test-payment");
    const payloadHash = ethers.keccak256(ethers.toUtf8Bytes("synthetic-travel-rule-payload"));

    await (await token.transfer(principalSigner.address, ethers.parseUnits("5", 6))).wait();
    await (await token.connect(principalSigner).approve(await registry.getAddress(), ethers.MaxUint256)).wait();
    const args = [paymentId, principalSigner.address, recipientSigner.address, await token.getAddress(), ethers.parseUnits("1", 6), payloadHash, ethers.ZeroHash];

    await assert.rejects(registry.connect(otherAgent).payAndRecord(...args), /unauthorized agent/);
    await (await registry.connect(agent).payAndRecord(...args)).wait();

    const balanceBeforeDuplicate = await token.balanceOf(recipientSigner.address);
    await assert.rejects(registry.connect(agent).payAndRecord(...args), /payment already recorded/);
    assert.equal(await token.balanceOf(recipientSigner.address), balanceBeforeDuplicate);

    assert.equal(await token.balanceOf(recipientSigner.address), ethers.parseUnits("1", 6));
    const record = await registry.payments(paymentId);
    assert.equal(record.travelRuleHash, payloadHash);
    assert.equal(record.agent, agent.address);
  });

  it("rolls back a payment when token allowance is insufficient", async function () {
    const [owner, agent, principalSigner, recipientSigner] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("TestToken", owner);
    const token = await Token.deploy(ethers.parseUnits("10", 6));
    const Registry = await ethers.getContractFactory("PaymentRegistry", owner);
    const registry = await Registry.deploy(agent.address);
    const paymentId = ethers.id("insufficient-allowance");
    const hash = ethers.keccak256(ethers.toUtf8Bytes("travel-rule"));

    await (await token.transfer(principalSigner.address, ethers.parseUnits("2", 6))).wait();
    const principalBalanceBefore = await token.balanceOf(principalSigner.address);
    await assert.rejects(registry.connect(agent).payAndRecord(
      paymentId, principalSigner.address, recipientSigner.address, await token.getAddress(),
      ethers.parseUnits("1", 6), hash, ethers.ZeroHash
    ), /allowance exceeded/);

    assert.equal(await token.balanceOf(principalSigner.address), principalBalanceBefore);
    assert.equal(await token.balanceOf(recipientSigner.address), 0n);
    assert.equal((await registry.payments(paymentId)).timestamp, 0n);
    assert.equal(await registry.queryFilter(registry.filters.PaymentRecorded()).then((events) => events.length), 0);
  });

  it("blocks a token callback from re-entering as the authorized agent", async function () {
    const [owner, agent, principalSigner, recipientSigner] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("MockReentrantToken", owner);
    const token = await Token.deploy();
    const Registry = await ethers.getContractFactory("PaymentRegistry", owner);
    const registry = await Registry.deploy(agent.address);
    const paymentId = ethers.id("reentrant-token-callback");
    const hash = ethers.keccak256(ethers.toUtf8Bytes("travel-rule"));
    const amount = 1_000_000n;

    await (await token.mint(principalSigner.address, amount)).wait();
    await (await token.connect(principalSigner).approve(await registry.getAddress(), amount)).wait();
    await (await token.configureReentry(await registry.getAddress(), paymentId)).wait();
    const tx = await registry.connect(agent).payAndRecord(
      paymentId, principalSigner.address, recipientSigner.address, await token.getAddress(),
      amount, hash, ethers.ZeroHash
    );
    const receipt = await tx.wait();
    const registryAddress = (await registry.getAddress()).toLowerCase();

    assert.equal(await token.reentryBlocked(), true);
    assert.equal(await token.balanceOf(recipientSigner.address), amount);
    assert.equal(await registry.queryFilter(registry.filters.PaymentRecorded()).then((events) => events.length), 1);
    assert.equal(receipt.logs.filter((log) => log.address.toLowerCase() === registryAddress).length, 1);
  });
});
