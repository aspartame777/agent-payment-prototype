const fs = require("node:fs");
const path = require("node:path");

const EMPTY_STATE = {
  version: 1,
  authorizations: {},
  spentByDay: {},
  paymentRequests: {},
  auditEvents: [],
  seenMessageIds: []
};

class StateStore {
  constructor(filename) {
    this.filename = filename;
    this.state = this.read();
  }

  read() {
    if (!fs.existsSync(this.filename)) return structuredClone(EMPTY_STATE);
    const parsed = JSON.parse(fs.readFileSync(this.filename, "utf8"));
    if (parsed.version !== EMPTY_STATE.version) throw new Error("Unsupported prototype state file version");
    return { ...structuredClone(EMPTY_STATE), ...parsed };
  }

  get() {
    return this.state;
  }

  update(mutator) {
    mutator(this.state);
    const directory = path.dirname(this.filename);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryPath = `${this.filename}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporaryPath, this.filename);
  }
}

module.exports = { StateStore };
