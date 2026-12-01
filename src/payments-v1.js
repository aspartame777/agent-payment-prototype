const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("ethers");
const { createVaspPair, createKeys } = require("./travel-rule");
const { buildIvmsPayload, validateMandatory } = require("./ivms101");
const {
  hashMandate,
  hashPaymentIntent,
  computePaymentId,
  makeMandate,
  makePaymentIntent,
  makeVaspAttestation,
  messageIdHash,
  vaspId,
  signMandate,
  signPaymentIntent,
  signVaspAttestation
} = require("./protocol-v1");

const DEMO_PHRASE = "test test test test test test test test test test test junk";
const TOKEN_ABI = [
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)"
];

function walletForIndex(provider, index, phrase = process.env.DEMO_MNEMONIC || DEMO_PHRASE) {
  return ethers.HDNodeWallet.fromPhrase(phrase, "", `m/44'/60'/0'/0/${index}`).connect(provider);
}

function loadAbi(name) {
  const base = path.join(__dirname, "..", "artifacts", "contracts");
  const candidates = [
    path.join(base, `${name}.sol`, `${name}.json`),
    path.join(base, name, `${name}.json`)
  ];
  const artifactPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!artifactPath) throw new Error(`Artifact not found for ${name}`);
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  return artifact.abi;
}

async function createV1Payments({ deployments, provider, stateStore }) {
  const state = stateStore.get();
  state.v1VaspKeys ||= createKeys();
  state.v1VaspReceipts ||= {};
  stateStore.update(() => {});

  const vasp = createVaspPair({
    keys: state.v1VaspKeys,
    receipts: state.v1VaspReceipts,
    seenMessageIds: state.seenMessageIds || []
  });

  const chainId = Number(deployments.chainId);
  const paymentAddress = deployments.agentPayPayment;
  const registryAddress = deployments.delegationRegistry;
  const vaspRegistryAddress = deployments.vaspRegistry;

  const registry = new ethers.Contract(registryAddress, loadAbi("DelegationRegistry"), provider);
  const payment = new ethers.Contract(paymentAddress, loadAbi("AgentPayPayment"), provider);
  const token = new ethers.Contract(deployments.token, TOKEN_ABI, provider);
  const agentWallet = walletForIndex(provider, 2);
  const merchantWallet = walletForIndex(provider, deployments.merchantIndex ?? 12);
  const vaspAWallet = walletForIndex(provider, deployments.vaspA?.signerIndex ?? 13);
  const vaspBWallet = walletForIndex(provider, deployments.vaspB?.signerIndex ?? 14);

  async function mandateFor(principalIndex) {
    const principalWallet = walletForIndex(provider, principalIndex);
    const principal = await principalWallet.getAddress();
    const agent = await agentWallet.getAddress();
    const recipients = (deployments.testAccounts || [])
      .filter((account) => account.roles.includes("RECIPIENT"))
      .map((account) => account.address);

    const mandate = makeMandate({
      principal,
      agent,
      token: deployments.token,
      perTransactionLimit: ethers.parseUnits("25", 6),
      dailyLimit: ethers.parseUnits("100", 6),
      validFrom: Math.floor(Date.now() / 1000) - 60,
      validUntil: Math.floor(Date.now() / 1000) + 3600,
      nonce: 1,
      recipients
    });

    const mandateHash = hashMandate(mandate);
    const existing = await registry.mandate(mandateHash);
    const signature = await signMandate(principalWallet, registryAddress, mandate);
    if (existing[0].principal !== ethers.ZeroAddress) {
      return { mandate, mandateHash, principalSignature: signature };
    }
    const sorted = require("./protocol-v1").sortAddresses(recipients);
    await (await registry.connect(agentWallet).registerMandate(mandate, sorted, signature)).wait();
    return { mandate, mandateHash, principalSignature: signature };
  }

  async function issue({ principalIndex, recipientIndex, amount, resourceHash, invoiceNonce }) {
    const { mandate, mandateHash, principalSignature } = await mandateFor(principalIndex);
    const principalWallet = walletForIndex(provider, principalIndex);
    const recipientWallet = walletForIndex(provider, recipientIndex);
    const principal = await principalWallet.getAddress();
    const recipient = await recipientWallet.getAddress();
    const merchant = await merchantWallet.getAddress();
    const agent = await agentWallet.getAddress();
    const amountUnits = ethers.parseUnits(String(amount), 6);
    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    const invoiceId = ethers.solidityPackedKeccak256(
      ["bytes32", "uint256"],
      [resourceHash, invoiceNonce]
    );

    const draftIntent = makePaymentIntent({
      invoiceId,
      merchant,
      payee: recipient,
      token: deployments.token,
      amount: amountUnits,
      expiresAt,
      resourceHash,
      travelRulePayloadHash: ethers.ZeroHash
    });

    const paymentId = computePaymentId(chainId, paymentAddress, draftIntent, mandateHash);
    const principalName = (deployments.testAccounts || []).find((a) => a.address === principal)?.name || "Synthetic Principal";
    const beneficiaryName = (deployments.testAccounts || []).find((a) => a.address === recipient)?.name || "Synthetic Beneficiary";
    const originatingVaspId = vaspId(deployments.vaspA?.label || "VASP-A");
    const beneficiaryVaspId = vaspId(deployments.vaspB?.label || "VASP-B");

    const ivmsPayload = buildIvmsPayload({
      originator: { name: principalName, accountRef: principal, address: principal },
      beneficiary: { name: beneficiaryName, accountRef: recipient, address: recipient },
      originatingVasp: { vaspId: originatingVaspId, vaspName: deployments.vaspA?.label || "VASP-A" },
      beneficiaryVasp: { vaspId: beneficiaryVaspId, vaspName: deployments.vaspB?.label || "VASP-B" },
      transaction: {
        transactionReference: paymentId,
        asset: deployments.token,
        amount: String(amountUnits),
        timestamp: new Date().toISOString()
      },
      agent: { agentId: agent, taskId: `agentpay:${paymentId}`, mandateVersion: mandateHash }
    });
    validateMandatory(ivmsPayload);
    const message = await vasp.exchange(ivmsPayload);

    const travelRulePayloadHash = `0x${message.hash}`;
    const intent = makePaymentIntent({
      invoiceId,
      merchant,
      payee: recipient,
      token: deployments.token,
      amount: amountUnits,
      expiresAt,
      resourceHash,
      travelRulePayloadHash
    });

    const merchantSignature = await signPaymentIntent(merchantWallet, paymentAddress, intent);
    const intentHash = hashPaymentIntent(intent);
    const msgIdHash = messageIdHash(message.messageId);

    const attestationA = makeVaspAttestation({
      vaspId: vaspId(deployments.vaspA?.label || "VASP-A"),
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash,
      messageIdHash: msgIdHash
    });
    const attestationB = makeVaspAttestation({
      vaspId: vaspId(deployments.vaspB?.label || "VASP-B"),
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash,
      messageIdHash: msgIdHash
    });
    const signatureA = await signVaspAttestation(vaspAWallet, vaspRegistryAddress, attestationA);
    const signatureB = await signVaspAttestation(vaspBWallet, vaspRegistryAddress, attestationB);

    return {
      principalIndex,
      intent,
      merchantSignature,
      mandateHash,
      mandate,
      principalSignature,
      paymentId,
      travelRulePayloadHash,
      messageId: message.messageId,
      ivmsPayload: message.payload,
      attestationA,
      signatureA,
      attestationB,
      signatureB
    };
  }

  async function settle(packageV1) {
    const principalWallet = walletForIndex(provider, packageV1.principalIndex);
    const principal = await principalWallet.getAddress();
    const allowance = await token.allowance(principal, paymentAddress);
    if (allowance < BigInt(packageV1.intent.amount)) {
      await (await token.connect(principalWallet).approve(paymentAddress, ethers.MaxUint256)).wait();
    }
    const tx = await payment
      .connect(agentWallet)
      .settle({
        intent: packageV1.intent,
        merchantSignature: packageV1.merchantSignature,
        mandateHash: packageV1.mandateHash,
        attestationA: { attestation: packageV1.attestationA, signature: packageV1.signatureA },
        attestationB: { attestation: packageV1.attestationB, signature: packageV1.signatureB },
        complianceProof: "0x"
      });
    await tx.wait();
    return packageV1.paymentId;
  }

  async function receipt(paymentId) {
    const record = await payment.payment(paymentId);
    return {
      paymentId,
      settled: record.amount !== 0n,
      invoiceId: record.invoiceId,
      mandateHash: record.mandateHash,
      principal: record.principal,
      agent: record.agent,
      merchant: record.merchant,
      recipient: record.recipient,
      token: record.token,
      amount: record.amount.toString(),
      travelRulePayloadHash: record.travelRulePayloadHash,
      transactionReference: record.transactionReference,
      complianceProofHash: record.complianceProofHash
    };
  }

  return { issue, settle, receipt, payment, registry, agentWallet, merchantWallet, vaspAWallet, vaspBWallet };
}

module.exports = { createV1Payments, walletForIndex };
