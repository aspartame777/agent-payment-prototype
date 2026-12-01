const assert = require("node:assert/strict");
const { ethers } = require("hardhat");
const { walletForIndex } = require("../src/payments-v1");
const {
  computePaymentId,
  hashMandate,
  hashPaymentIntent,
  makeMandate,
  makePaymentIntent,
  makeVaspAttestation,
  messageIdHash,
  signMandate,
  signPaymentIntent,
  signVaspAttestation,
  sortAddresses,
  vaspId
} = require("../src/protocol-v1");
const { createVaspPair, createKeys } = require("../src/travel-rule");

describe("AgentPay protocol v1 contracts", function () {
  async function fixture() {
    const [owner] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("TestToken");
    const token = await Token.deploy(ethers.parseUnits("1000000", 6));
    await token.waitForDeployment();

    const principalWallet = walletForIndex(ethers.provider, 1);
    const agentWallet = walletForIndex(ethers.provider, 2);
    const merchantWallet = walletForIndex(ethers.provider, 12);
    const vaspAWallet = walletForIndex(ethers.provider, 13);
    const vaspBWallet = walletForIndex(ethers.provider, 14);

    await (await token.transfer(principalWallet.address, ethers.parseUnits("100", 6))).wait();

    const DelegationRegistry = await ethers.getContractFactory("DelegationRegistry");
    const delegation = await DelegationRegistry.deploy();
    await delegation.waitForDeployment();

    const VaspRegistry = await ethers.getContractFactory("VaspRegistry");
    const vaspRegistry = await VaspRegistry.deploy();
    await vaspRegistry.waitForDeployment();

    const AgentPayPayment = await ethers.getContractFactory("AgentPayPayment");
    const payment = await AgentPayPayment.deploy(delegation.target, vaspRegistry.target);
    await payment.waitForDeployment();
    await (await delegation.setPaymentContract(payment.target)).wait();
    await (await token.connect(principalWallet).approve(payment.target, ethers.MaxUint256)).wait();

    const vaspAId = vaspId("VASP-A");
    const vaspBId = vaspId("VASP-B");
    await (await vaspRegistry.registerVasp(vaspAId, vaspAWallet.address)).wait();
    await (await vaspRegistry.registerVasp(vaspBId, vaspBWallet.address)).wait();

    return {
      owner,
      token,
      delegation,
      vaspRegistry,
      payment,
      principalWallet,
      agentWallet,
      merchantWallet,
      vaspAWallet,
      vaspBWallet,
      vaspAId,
      vaspBId
    };
  }

  it("settles a signed mandate, merchant intent, and two VASP attestations", async function () {
    const f = await fixture();
    const recipientWallet = walletForIndex(ethers.provider, 3);
    const recipients = [recipientWallet.address];
    const now = Math.floor(Date.now() / 1000);
    const mandate = makeMandate({
      principal: f.principalWallet.address,
      agent: f.agentWallet.address,
      token: f.token.target,
      perTransactionLimit: ethers.parseUnits("25", 6),
      dailyLimit: ethers.parseUnits("100", 6),
      validFrom: now - 60,
      validUntil: now + 3600,
      nonce: 1,
      recipients
    });
    const mandateHash = hashMandate(mandate);
    const mandateSignature = await signMandate(f.principalWallet, f.delegation.target, mandate);
    await (await f.delegation.registerMandate(mandate, sortAddresses(recipients), mandateSignature)).wait();

    const amount = ethers.parseUnits("2", 6);
    const expiresAt = now + 300;
    const resourceHash = ethers.id("premium-report");
    const invoiceId = ethers.solidityPackedKeccak256(["bytes32", "uint256"], [resourceHash, 1]);
    const draft = makePaymentIntent({
      invoiceId,
      merchant: f.merchantWallet.address,
      payee: recipientWallet.address,
      token: f.token.target,
      amount,
      expiresAt,
      resourceHash,
      travelRulePayloadHash: ethers.ZeroHash
    });

    const chainId = Number((await ethers.provider.getNetwork()).chainId);
    const paymentId = computePaymentId(chainId, f.payment.target, draft, mandateHash);
    const vasp = createVaspPair({ keys: createKeys() });
    const message = await vasp.exchange({
      paymentId,
      principalRef: f.principalWallet.address,
      recipientRef: recipientWallet.address,
      originatorName: "Harper Wells",
      beneficiaryName: "Finley Rhodes",
      agent: f.agentWallet.address,
      amountUnits: String(amount),
      asset: f.token.target,
      registry: f.payment.target,
      chainId,
      mandateVersion: mandateHash,
      expiresAt: mandate.validUntil
    });

    const travelRulePayloadHash = `0x${message.hash}`;
    const intent = makePaymentIntent({
      invoiceId,
      merchant: f.merchantWallet.address,
      payee: recipientWallet.address,
      token: f.token.target,
      amount,
      expiresAt,
      resourceHash,
      travelRulePayloadHash
    });
    const merchantSignature = await signPaymentIntent(f.merchantWallet, f.payment.target, intent);
    const intentHash = hashPaymentIntent(intent);
    const msgIdHash = messageIdHash(message.messageId);

    const attestationA = makeVaspAttestation({
      vaspId: f.vaspAId,
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash,
      messageIdHash: msgIdHash
    });
    const attestationB = makeVaspAttestation({
      vaspId: f.vaspBId,
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash,
      messageIdHash: msgIdHash
    });
    const signatureA = await signVaspAttestation(f.vaspAWallet, f.vaspRegistry.target, attestationA);
    const signatureB = await signVaspAttestation(f.vaspBWallet, f.vaspRegistry.target, attestationB);

    await (await f.payment
      .connect(f.agentWallet)
      .settle({
        intent,
        merchantSignature,
        mandateHash,
        attestationA: { attestation: attestationA, signature: signatureA },
        attestationB: { attestation: attestationB, signature: signatureB },
        complianceProof: "0x"
      }))
      .wait();

    assert.equal(await f.payment.isSettled(paymentId), true);
    assert.equal(await f.token.balanceOf(recipientWallet.address), amount);
    const record = await f.payment.payment(paymentId);
    assert.equal(record.principal, f.principalWallet.address);
    assert.equal(record.recipient, recipientWallet.address);
    assert.equal(record.travelRulePayloadHash, travelRulePayloadHash);
  });

  it("rejects a tampered VASP attestation before transferring", async function () {
    const f = await fixture();
    const recipientWallet = walletForIndex(ethers.provider, 3);
    const recipients = [recipientWallet.address];
    const now = Math.floor(Date.now() / 1000);
    const mandate = makeMandate({
      principal: f.principalWallet.address,
      agent: f.agentWallet.address,
      token: f.token.target,
      perTransactionLimit: ethers.parseUnits("25", 6),
      dailyLimit: ethers.parseUnits("100", 6),
      validFrom: now - 60,
      validUntil: now + 3600,
      nonce: 2,
      recipients
    });
    const mandateHash = hashMandate(mandate);
    await (await f.delegation.registerMandate(mandate, sortAddresses(recipients), await signMandate(f.principalWallet, f.delegation.target, mandate))).wait();

    const amount = ethers.parseUnits("2", 6);
    const resourceHash = ethers.id("premium-report");
    const invoiceId = ethers.solidityPackedKeccak256(["bytes32", "uint256"], [resourceHash, 2]);
    const intent = makePaymentIntent({
      invoiceId,
      merchant: f.merchantWallet.address,
      payee: recipientWallet.address,
      token: f.token.target,
      amount,
      expiresAt: now + 300,
      resourceHash,
      travelRulePayloadHash: ethers.keccak256(ethers.toUtf8Bytes("wrong-payload"))
    });
    const merchantSignature = await signPaymentIntent(f.merchantWallet, f.payment.target, intent);
    const chainId = Number((await ethers.provider.getNetwork()).chainId);
    const paymentId = computePaymentId(chainId, f.payment.target, intent, mandateHash);
    const intentHash = hashPaymentIntent(intent);

    const attestationA = makeVaspAttestation({
      vaspId: f.vaspAId,
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash: intent.travelRulePayloadHash,
      messageIdHash: ethers.id("message-1")
    });
    const attestationB = makeVaspAttestation({
      vaspId: f.vaspBId,
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash: ethers.keccak256(ethers.toUtf8Bytes("different-payload")),
      messageIdHash: ethers.id("message-1")
    });
    const signatureA = await signVaspAttestation(f.vaspAWallet, f.vaspRegistry.target, attestationA);
    const signatureB = await signVaspAttestation(f.vaspBWallet, f.vaspRegistry.target, attestationB);

    await assert.rejects(
      f.payment
        .connect(f.agentWallet)
        .settle({
          intent,
          merchantSignature,
          mandateHash,
          attestationA: { attestation: attestationA, signature: signatureA },
          attestationB: { attestation: attestationB, signature: signatureB },
          complianceProof: "0x"
        }),
      /VaspAttestationInvalid/
    );
    assert.equal(await f.token.balanceOf(recipientWallet.address), 0n);
  });
});
