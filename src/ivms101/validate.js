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

function validateMandatory(payload) {
  const missing = REQUIRED_PATHS.filter((path) => {
    const value = readPath(payload, path);
    return value === undefined || value === null || value === "";
  });
  if (missing.length > 0) {
    throw new Error(`Missing mandatory IVMS101 fields: ${missing.map((p) => p.join(".")).join(", ")}`);
  }
  return true;
}

module.exports = { validateMandatory, REQUIRED_PATHS };
