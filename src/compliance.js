const crypto = require("node:crypto");
const path = require("node:path");
const artifacts = path.join(__dirname, "../zk-artifacts");
const { ethers } = require("ethers");
const { buildPoseidon } = require("circomlibjs");
const { groth16 } = require("snarkjs");

const directory = path.join(__dirname, "../data/zk");
const proofTypes = ["uint256[2]", "uint256[2][2]", "uint256[2]", "uint256[13]", "bytes32"];
const coder = ethers.AbiCoder.defaultAbiCoder();
let poseidonPromise;
async function hasher() {
  poseidonPromise ||= buildPoseidon();
  const hash = await poseidonPromise;
  return (values) => hash.F.toString(hash(values));
}

function syntheticIdentity(account) {
  if (account.entityType === "LEGAL_PERSON") {
    return {
      entityType: account.entityType, name: account.name, address: account.address,
      accountRef: account.address, countryOfRegistration: "HK",
      customerIdentification: "DEMO-COMPANY-" + account.index
    };
  }
  return {
    name: account.name, address: account.address, accountRef: account.address,
    countryOfResidence: "HK", nationalIdentification: "DEMO-HK-" + account.index,
    dateAndPlaceOfBirth: {dateOfBirth: "1990-01-01", placeOfBirth: "Hong Kong"}
  };
}

async function enroll(accounts) {
  const hash = await hasher();
  const scalarModulus = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
  const field = (value) => BigInt(ethers.id(value)) % scalarModulus;
  const customers = {};
  const leaves = Array(16).fill("0");
  for (const account of accounts) {
    if (account.index >= leaves.length) throw Error("Customer tree is full");
    const identity = syntheticIdentity(account);
    const opening = [field("customer:" + account.address), field(identity.name),
      field(identity.nationalIdentification || identity.customerIdentification), 344, field(identity.accountRef),
      BigInt("0x" + crypto.randomBytes(31).toString("hex"))].map(String);
    leaves[account.index] = hash(opening);
    customers[account.index] = { identity, opening, commitment: leaves[account.index] };
  }
  const levels = [leaves];
  while (levels.at(-1).length > 1) {
    const current = levels.at(-1);
    levels.push(current.filter((_, i) => i % 2 === 0).map((_, i) => hash(current.slice(2*i, 2*i+2))));
  }
  for (const [index, customer] of Object.entries(customers)) {
    let position = Number(index);
    customer.sibling = [];
    customer.direction = [];
    for (const level of levels.slice(0,-1)) {
      customer.sibling.push(level[position ^ 1]);
      customer.direction.push(position % 2);
      position >>= 1;
    }
  }
  return { customers, root: levels.at(-1)[0] };
}

function bindMessage(messageIdHash, originator, beneficiary) {
  return ethers.keccak256(coder.encode(["bytes32","uint256","uint256"], [messageIdHash, originator, beneficiary]));
}

async function prove(intentHash, paymentId, intent, parties, snapshots, messageIdHash) {
  const hash = await hasher();
  const limbs = (hex) => [BigInt(hex) >> 128n, BigInt.asUintN(128, BigInt(hex))];
  const context = [...limbs(intentHash), ...limbs(paymentId), intent.amount, BigInt(intent.token),
    ...parties.map(p => p.commitment), ...snapshots.map(s => BigInt(s[0])), ...snapshots.map(s => s[1])].map(String);
  context.push(hash([1, context[2], context[3]]));
  const witness = { context, opening: parties.map(p => p.opening), sibling: parties.map(p => p.sibling),
    direction: parties.map(p => p.direction) };
  const { proof, publicSignals } = await groth16.fullProve(witness, path.join(artifacts, "compliance.wasm"),
    path.join(artifacts, "payment.zkey"), undefined, undefined, {singleThread:true});
  const [a,b,c,x] = JSON.parse("[" + await groth16.exportSolidityCallData(proof, publicSignals) + "]");
  return coder.encode(proofTypes, [a,b,c,x,messageIdHash]);
}

module.exports = { enroll, bindMessage, prove, proofTypes, directory, syntheticIdentity };
