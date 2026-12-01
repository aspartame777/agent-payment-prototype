const { ethers } = require("ethers");

const NAME = "AgentPay";
const VERSION = "1";
const PAYMENT_RAIL_402 = ethers.id("agentpay-402-v1");
const TRAVEL_RULE_PROFILE = ethers.id("IVMS101-MANDATORY-v1");

const TYPES = {
  DelegationMandate: [
    { name: "schemaVersion", type: "uint64" },
    { name: "principal", type: "address" },
    { name: "agent", type: "address" },
    { name: "token", type: "address" },
    { name: "perTransactionLimit", type: "uint256" },
    { name: "dailyLimit", type: "uint256" },
    { name: "validFrom", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "nonce", type: "uint64" },
    { name: "allowlistHash", type: "bytes32" },
    { name: "paymentRailHash", type: "bytes32" }
  ],
  PaymentIntent: [
    { name: "schemaVersion", type: "uint64" },
    { name: "invoiceId", type: "bytes32" },
    { name: "merchant", type: "address" },
    { name: "payee", type: "address" },
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "expiresAt", type: "uint64" },
    { name: "resourceHash", type: "bytes32" },
    { name: "travelRulePayloadHash", type: "bytes32" },
    { name: "travelRuleProfileHash", type: "bytes32" }
  ],
  VaspAttestation: [
    { name: "schemaVersion", type: "uint64" },
    { name: "vaspId", type: "bytes32" },
    { name: "paymentIntentHash", type: "bytes32" },
    { name: "transactionReference", type: "bytes32" },
    { name: "travelRulePayloadHash", type: "bytes32" },
    { name: "messageIdHash", type: "bytes32" }
  ]
};

function domain(chainId, verifyingContract) {
  return { name: NAME, version: VERSION, chainId, verifyingContract };
}

function hashMandate(mandate) {
  return ethers.TypedDataEncoder.hashStruct(
    "DelegationMandate",
    { DelegationMandate: TYPES.DelegationMandate },
    mandate
  );
}

function hashPaymentIntent(intent) {
  return ethers.TypedDataEncoder.hashStruct(
    "PaymentIntent",
    { PaymentIntent: TYPES.PaymentIntent },
    intent
  );
}

function hashVaspAttestation(attestation) {
  return ethers.TypedDataEncoder.hashStruct(
    "VaspAttestation",
    { VaspAttestation: TYPES.VaspAttestation },
    attestation
  );
}

function sortAddresses(addresses) {
  return [...new Set(addresses.map((address) => address.toLowerCase()))].sort();
}

function allowlistHash(addresses) {
  const sorted = sortAddresses(addresses);
  return ethers.solidityPackedKeccak256(["address[]"], [sorted]);
}

function computePaymentId(chainId, paymentAddress, intent, mandateHash) {
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const encoded = coder.encode(
    [
      "uint256",
      "address",
      "uint64",
      "bytes32",
      "bytes32",
      "address",
      "address",
      "address",
      "uint256",
      "uint64",
      "bytes32",
      "bytes32"
    ],
    [
      chainId,
      paymentAddress,
      intent.schemaVersion,
      intent.invoiceId,
      mandateHash,
      intent.merchant,
      intent.payee,
      intent.token,
      intent.amount,
      intent.expiresAt,
      intent.resourceHash,
      intent.travelRuleProfileHash
    ]
  );
  return ethers.keccak256(encoded);
}

function makeMandate({
  principal,
  agent,
  token,
  perTransactionLimit,
  dailyLimit,
  validFrom,
  validUntil,
  nonce,
  recipients
}) {
  return {
    schemaVersion: 1,
    principal,
    agent,
    token,
    perTransactionLimit: BigInt(perTransactionLimit),
    dailyLimit: BigInt(dailyLimit),
    validFrom,
    validUntil,
    nonce,
    allowlistHash: allowlistHash(recipients),
    paymentRailHash: PAYMENT_RAIL_402
  };
}

function makePaymentIntent({
  invoiceId,
  merchant,
  payee,
  token,
  amount,
  expiresAt,
  resourceHash,
  travelRulePayloadHash,
  travelRuleProfileHash = TRAVEL_RULE_PROFILE
}) {
  return {
    schemaVersion: 1,
    invoiceId,
    merchant,
    payee,
    token,
    amount: BigInt(amount),
    expiresAt,
    resourceHash,
    travelRulePayloadHash,
    travelRuleProfileHash
  };
}

function makeVaspAttestation({
  vaspId,
  paymentIntentHash,
  transactionReference,
  travelRulePayloadHash,
  messageIdHash
}) {
  return {
    schemaVersion: 1,
    vaspId,
    paymentIntentHash,
    transactionReference,
    travelRulePayloadHash,
    messageIdHash
  };
}

function messageIdHash(messageId) {
  return ethers.id(messageId);
}

function vaspId(label) {
  return ethers.id(label);
}

async function signMandate(signer, registryAddress, mandate) {
  return signer.signTypedData(
    domain(await chainIdOf(signer), registryAddress),
    { DelegationMandate: TYPES.DelegationMandate },
    mandate
  );
}

async function signPaymentIntent(signer, paymentAddress, intent) {
  return signer.signTypedData(
    domain(await chainIdOf(signer), paymentAddress),
    { PaymentIntent: TYPES.PaymentIntent },
    intent
  );
}

async function signVaspAttestation(signer, vaspRegistryAddress, attestation) {
  return signer.signTypedData(
    domain(await chainIdOf(signer), vaspRegistryAddress),
    { VaspAttestation: TYPES.VaspAttestation },
    attestation
  );
}

async function chainIdOf(signer) {
  const network = await signer.provider.getNetwork();
  return Number(network.chainId);
}

module.exports = {
  TYPES,
  PAYMENT_RAIL_402,
  TRAVEL_RULE_PROFILE,
  hashMandate,
  hashPaymentIntent,
  hashVaspAttestation,
  sortAddresses,
  allowlistHash,
  computePaymentId,
  makeMandate,
  makePaymentIntent,
  makeVaspAttestation,
  messageIdHash,
  vaspId,
  signMandate,
  signPaymentIntent,
  signVaspAttestation
};
