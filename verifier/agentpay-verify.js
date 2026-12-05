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

function verifyVasp(packageV1, attestationKey, signatureKey, chainId, vaspRegistryAddress, vasp) {
  const attestation = packageV1[attestationKey];
  const signature = packageV1[signatureKey];
  const signer = ethers.verifyTypedData(
    typedDomain(chainId, vaspRegistryAddress),
    { VaspAttestation: TYPES.VaspAttestation },
    attestation,
    signature
  );
  if (vasp.vaspId !== attestation.vaspId) throw Error("Unexpected VASP ID");
  const expected = vasp.signer || walletAddress(vasp.signerIndex);
  if (signer !== expected) {
    throw new Error(`${attestationKey} signer mismatch: ${signer} != ${expected}`);
  }
  return attestation;
}

function verifyTravelRule(packageV1, paymentAddress, chainId) {
  const payload = packageV1.ivmsPayload;
  const actualPayloadHash = payload ? "0x"+sha256Hex(canonicalizeJson(payload)) : packageV1.travelRulePayloadHash;
  if (actualPayloadHash !== packageV1.travelRulePayloadHash || actualPayloadHash !== packageV1.intent.travelRulePayloadHash)
    throw Error("Travel Rule payload hash mismatch");
  let binding = messageIdHash(packageV1.messageId);
  if (packageV1.complianceProof) {
    const {proofTypes,bindMessage} = require("../src/compliance");
    const [, , , inputs, id] = ethers.AbiCoder.defaultAbiCoder().decode(proofTypes,packageV1.complianceProof);
    if (binding !== id) throw Error("Proof message reference mismatch");
    binding = bindMessage(id, inputs[6], inputs[7]);
    if (payload) {
      require("../src/ivms101").validateMandatory(payload,true);
      if (inputs[6] !== BigInt(payload.originator.customerCommitment) ||
          inputs[7] !== BigInt(payload.beneficiary.customerCommitment))
        throw Error("IVMS101 identity binding mismatch");
    }
  } else if (!payload) throw Error("Missing private evidence");
  if (payload && (payload.messageId !== packageV1.messageId ||
      payload.transaction.transactionReference !== packageV1.paymentId ||
      payload.transaction.asset !== packageV1.intent.token || BigInt(payload.transaction.amount) !== BigInt(packageV1.intent.amount) ||
      payload.originator.address !== packageV1.mandate.principal || payload.beneficiary.address !== packageV1.intent.payee ||
      payload.originatingVasp.vaspId !== packageV1.attestationA.vaspId || payload.beneficiaryVasp.vaspId !== packageV1.attestationB.vaspId))
    throw Error("Travel Rule settlement mismatch");
  if (packageV1.attestationA.messageIdHash !== binding || packageV1.attestationB.messageIdHash !== binding)
    throw Error("VASP message binding mismatch");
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
    deployments.vaspA
  );
  const attestationB = verifyVasp(
    packageV1,
    "attestationB",
    "signatureB",
    chainId,
    deployments.vaspRegistry,
    deployments.vaspB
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

async function verifySettlement(pkg, deployments, provider) {
  const result = verifyPackage(pkg, deployments);
  if (!deployments.complianceVerifier) throw Error("Proof-required deployment expected");
  const payment = new ethers.Contract(deployments.agentPayPayment, [
    "function verifier() view returns (address)",
    "function payment(bytes32) view returns (bytes32,bytes32,address,address,address,address,address,uint256,bytes32,bytes32,bytes32)"
  ],provider);
  const chain = await provider.getNetwork();
  if (Number(chain.chainId) !== result.chainId || await payment.verifier() !== deployments.complianceVerifier)
    throw Error("Verification deployment mismatch");
  const record = await payment.payment(result.paymentId);
  if (record[7] !== BigInt(pkg.intent.amount) || record[8] !== result.travelRulePayloadHash ||
      record[10] !== ethers.keccak256(pkg.complianceProof)) throw Error("Settlement evidence mismatch");
  return {...result, proofVerifiedOnChain:true};
}

async function main() {
  const packagePath = process.argv[2];
  if (packagePath === "--ivms101" && process.argv[3]) {
    require("../src/ivms101").parseIvms101(JSON.parse(fs.readFileSync(process.argv[3],"utf8")));
    console.log(JSON.stringify({valid:true,standard:"IVMS101.2023"}));
    return;
  }
  const deploymentsPath =
    process.argv[3] || path.join(__dirname, "..", "deployments.json");
  if (!packagePath) {
    console.error("Usage: node verifier/agentpay-verify.js <package.json> [deployments.json]");
    process.exit(2);
  }
  const packageV1 = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8"));
  const result = deployments.complianceVerifier
    ? await verifySettlement(packageV1,deployments,new ethers.JsonRpcProvider(process.env.RPC_URL || "http://127.0.0.1:8545"))
    : verifyPackage(packageV1, deployments);
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { verifyPackage, verifySettlement };
