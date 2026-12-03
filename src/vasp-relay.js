const {createKeys, createVaspPair} = require("./travel-rule");
const {validateMandatory} = require("./ivms101");

function wire(message) {
  return {...message.encryptedPayload, signature: message.signature};
}

function createVaspRelay(store, intermediary, hooks) {
  const state = store.get();
  const saved = state.v1Relay ||= {
    incomingKeys: createKeys(), outgoingKeys: createKeys(),
    incomingReceipts: {}, outgoingReceipts: {}, forwarded: {}
  };
  const save = () => store.update(() => {});
  save();
  const incoming = createVaspPair({
    keys: saved.incomingKeys, receipts: saved.incomingReceipts,
    receiverLabel: intermediary.vaspName, onReceipt: save
  });
  const outgoing = createVaspPair({
    keys: saved.outgoingKeys, receipts: saved.outgoingReceipts, onReceipt: save
  });

  async function deliver(message, expected) {
    const envelope = wire(message);
    const {payload} = incoming.verifyEnvelope(envelope);
    validateMandatory(payload, true);
    if (payload.intermediaryVasp?.vaspId !== intermediary.vaspId)
      throw Error("Travel Rule route does not identify this intermediary");
    const intermediaryAck = incoming.receive(envelope);
    incoming.verifyBinding({...message, acknowledgement: intermediaryAck}, expected);
    let forwarded = saved.forwarded[payload.messageId];
    if (!forwarded) {
      const sealed = outgoing.seal(payload);
      forwarded = saved.forwarded[payload.messageId] = wire(sealed);
      save();
    }
    await hooks.beforeVaspRelayForward?.();
    const beneficiaryAck = outgoing.receive(forwarded);
    await hooks.afterVaspRelayReceive?.();
    outgoing.verifyBinding({
      payload, messageId: message.messageId, hash: message.hash,
      signature: forwarded.signature, acknowledgement: beneficiaryAck
    }, expected);
    return {acknowledgement: beneficiaryAck, intermediaryAck, forwarded};
  }

  return {prepare: incoming.prepare, deliver};
}

module.exports = {createVaspRelay};
