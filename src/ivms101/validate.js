const {canonicalizeJson} = require("./canonicalize");
const {toIvms101} = require("./model");

const REQUIRED_PATHS = [
  ["originator", "name"],
  ["originator", "accountRef"],
  ["beneficiary", "name"],
  ["beneficiary", "accountRef"],
  ["originatingVasp", "vaspId"],
  ["beneficiaryVasp", "vaspId"],
  ["transaction", "transactionReference"],
  ["transaction", "asset"],
  ["transaction", "amount"],
  ["agent", "agentId"],
  ["agent", "mandateVersion"]
];

function readPath(payload, path) {
  return path.reduce((value, key) => (value == null ? value : value[key]), payload);
}

function validateMandatory(payload, fullProfile = false) {
  const paths = [...REQUIRED_PATHS];
  if (fullProfile) {
    paths.push(["transaction","timestamp"]);
    for (const role of ["originator","beneficiary"]) {
      paths.push([role,"address"], [role,"customerCommitment"]);
      if (payload[role]?.entityType === "LEGAL_PERSON") {
        paths.push([role,"countryOfRegistration"], [role,"customerIdentification"]);
      } else {
        paths.push([role,"countryOfResidence"], [role,"nationalIdentification"],
          [role,"dateAndPlaceOfBirth","dateOfBirth"], [role,"dateAndPlaceOfBirth","placeOfBirth"]);
      }
    }
  }
  if (fullProfile && payload.intermediaryVasp)
    paths.push(["intermediaryVasp","vaspId"], ["intermediaryVasp","vaspName"]);
  const missing = paths.filter((path) => {
    const value = readPath(payload, path);
    return value === undefined || value === null || value === "";
  });
  if (missing.length > 0) {
    throw new Error(`Missing mandatory IVMS101 fields: ${missing.map((p) => p.join(".")).join(", ")}`);
  }
  if (fullProfile) validateIvms101Binding(payload);
  return true;
}

function parseIvms101(message) {
  const parsed = require("ivms101").IVMS101_2023Schema.parse(message);
  // ivms101 2.0.0 strips Person.accountNumber during parsing. The 2023
  // specification defines it on Person, so validate and preserve it here.
  function preserveAccountNumbers(source, target) {
    if (!Object.hasOwn(source, "accountNumber")) return;
    const accounts = source.accountNumber;
    if (!Array.isArray(accounts) || accounts.some(account =>
      typeof account !== "string" || !account.trim() || [...account].length > 512)) {
      throw Error("Invalid IVMS101 accountNumber");
    }
    target.accountNumber = [...accounts];
  }
  for (const [role, people] of [["originator", "originatorPerson"], ["beneficiary", "beneficiaryPerson"]]) {
    preserveAccountNumbers(message[role], parsed[role]);
    parsed[role][people].forEach((person, i) => preserveAccountNumbers(message[role][people][i], person));
  }
  for (const role of ["originatingVASP", "beneficiaryVASP"]) {
    if (parsed[role]) preserveAccountNumbers(message[role], parsed[role]);
  }
  parsed.transferPath?.transferPath.forEach((hop, i) => {
    preserveAccountNumbers(message.transferPath.transferPath[i].intermediaryVASP, hop.intermediaryVASP);
  });
  return parsed;
}

function validateIvms101Binding(payload) {
  parseIvms101(payload.ivms101);
  const actual = canonicalizeJson(payload.ivms101);
  if (actual !== canonicalizeJson(toIvms101(payload)) &&
      actual !== canonicalizeJson(toIvms101(payload, {legacy:true}))) {
    throw Error("IVMS101 identity binding mismatch");
  }
}

module.exports = { validateMandatory, parseIvms101, REQUIRED_PATHS };
