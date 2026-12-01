#!/usr/bin/env node
const path = require("node:path");
const { StateStore } = require("../src/state-store");
const { createKeys } = require("../src/travel-rule");
const { startVaspService } = require("../src/vasp-service");

const statePath =
  process.env.STATE_PATH || path.join(__dirname, "..", "data", "vasp-gateway-state.json");
const stateStore = new StateStore(statePath);
const state = stateStore.get();
state.vaspKeys ||= createKeys();
state.vaspReceipts ||= {};
stateStore.update(() => {});

startVaspService({
  port: Number(process.env.PORT || 3100),
  keys: state.vaspKeys,
  receipts: state.vaspReceipts,
  seenMessageIds: state.seenMessageIds || []
});
