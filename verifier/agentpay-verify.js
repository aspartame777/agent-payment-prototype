#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ethers } = require("ethers");
const {
  TYPES,
  hashPaymentIntent,
  hashMandate,
  computePaymentId,
  messageIdHash
} = require("../src/protocol-v1");
const { canonicalizeJson } = require("../src/ivms101/canonicalize");

const DEMO_PHRASE = "test test test test test test test test test test test junk";

function walletAddress(index) {
  const wallet = ethers.HDNodeWallet.fromPhrase(DEMO_PHRASE, "", `m/44'/60'/0'/0/${index}`);
  return wallet.address;
}

function typedDomain(chainId, verifyingContract) {
  return { name: "AgentPay", version: "1", chainId, verifyingContract };
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function verifyMandate(packageV1, chainId, delegationRegistryAddress) {
  const expectedHash = hashMandate(packageV1.mandate);
  if (expectedHash !== packageV1.mandateHash) {
    throw new Error(`Mandate hash mismatch: ${expectedHash} != ${packageV1.mandateHash}`);
  }
  const signer = ethers.verifyTypedData(
    typedDomain(chainId, delegationRegistryAddress),
    { DelegationMandate: TYPES.DelegationMandate },
    packageV1.mandate,
    packageV1.principalSignature
  );
  if (signer !== packageV1.mandate.principal) {
    throw new Error(`Mandate signer mismatch: ${signer} != ${packageV1.mandate.principal}`);
  }
  return expectedHash;
}

function verifyMerchant(packageV1, chainId, paymentAddress) {
  const expectedHash = hashPaymentIntent(packageV1.intent);
  const signer = ethers.verifyTypedData(
    typedDomain(chainId, paymentAddress),
    { PaymentIntent: TYPES.PaymentIntent },
    packageV1.intent,
    packageV1.merchantSignature
  );
  if (signer !== packageV1.intent.merchant) {
    throw new Error(`Merchant signer mismatch: ${signer} != ${packageV1.intent.merchant}`);
  }
  return expectedHash;
}

function verifyVasp(packageV1, attestationKey, signatureKey, chainId, vaspRegistryAddress, signerIndex) {
  const attestation = packageV1[attestationKey];
  const signature = packageV1[signatureKey];
  const signer = ethers.verifyTypedData(
    typedDomain(chainId, vaspRegistryAddress),
    { VaspAttestation: TYPES.VaspAttestation },
    attestation,
    signature
  );
  const expected = walletAddress(signerIndex);
  if (signer !== expected) {
    throw new Error(`${label} signer mismatch: ${signer} != ${expected}`);
  }
  return attestation;
}

function verifyTravelRule(packageV1, paymentAddress, chainId) {
  const actualPayloadHash = `0x${sha256Hex(canonicalizeJson(packageV1.ivmsPayload))}`;
  if (actualPayloadHash !== packageV1.travelRulePayloadHash) {
    throw new Error(`Travel Rule payload hash mismatch: ${actualPayloadHash}`);
  }
  const actualMessageIdHash = messageIdHash(packageV1.messageId);
  const attestation = packageV1.attestationA;
  if (attestation.messageIdHash !== actualMessageIdHash) {
    throw new Error("VASP A messageIdHash mismatch");
  }
  const expectedPaymentId = computePaymentId(chainId, paymentAddress, packageV1.intent, packageV1.mandateHash);
  if (packageV1.paymentId !== expectedPaymentId) {
    throw new Error(`paymentId mismatch: ${packageV1.paymentId} != ${expectedPaymentId}`);
  }
  return { actualPayloadHash, expectedPaymentId };
}

function verifyPackage(packageV1, deployments) {
  const chainId = Number(deployments.chainId);
  const mandateHash = verifyMandate(packageV1, chainId, deployments.delegationRegistry);
  const intentHash = verifyMerchant(packageV1, chainId, deployments.agentPayPayment);
  const attestationA = verifyVasp(
    packageV1,
    "attestationA",
    "signatureA",
    chainId,
    deployments.vaspRegistry,
    deployments.vaspA.signerIndex
  );
  const attestationB = verifyVasp(
    packageV1,
    "attestationB",
    "signatureB",
    chainId,
    deployments.vaspRegistry,
    deployments.vaspB.signerIndex
  );
  const { actualPayloadHash, expectedPaymentId } = verifyTravelRule(
    packageV1,
    deployments.agentPayPayment,
    chainId
  );

  const bindings = [attestationA, attestationB].map((attestation) => ({
    vaspId: attestation.vaspId,
    paymentIntentHash: attestation.paymentIntentHash,
    transactionReference: attestation.transactionReference,
    travelRulePayloadHash: attestation.travelRulePayloadHash
  }));
  const invalid = bindings.filter((binding) =>
    binding.paymentIntentHash !== intentHash ||
    binding.transactionReference !== expectedPaymentId ||
    binding.travelRulePayloadHash !== actualPayloadHash
  );
  if (invalid.length > 0) {
    throw new Error(`VASP binding mismatch: ${JSON.stringify(invalid)}`);
  }

  return {
    ok: true,
    chainId,
    mandateHash,
    paymentIntentHash: intentHash,
    paymentId: expectedPaymentId,
    travelRulePayloadHash: actualPayloadHash
  };
}

function main() {
  const packagePath = process.argv[2];
  const deploymentsPath =
    process.argv[3] || path.join(__dirname, "..", "deployments.json");
  if (!packagePath) {
    console.error("Usage: node verifier/agentpay-verify.js <package.json> [deployments.json]");
    process.exit(2);
  }
  const packageV1 = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8"));
  const result = verifyPackage(packageV1, deployments);
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) main();

module.exports = { verifyPackage };
