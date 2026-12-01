function canonicalizeValue(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeValue).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    const body = keys
      .map((key) => `${JSON.stringify(key)}:${canonicalizeValue(value[key])}`)
      .join(",");
    return `{${body}}`;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value);
}

function canonicalizeJson(value) {
  return canonicalizeValue(value);
}

function canonicalizeBytes(value) {
  return Buffer.from(canonicalizeValue(value), "utf8");
}

module.exports = { canonicalizeJson, canonicalizeBytes };
