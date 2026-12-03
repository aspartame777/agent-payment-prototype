const crypto = require("node:crypto");
const { canonicalizeJson } = require("./ivms101/canonicalize");

function canonicalize(payload) {
  return Buffer.from(canonicalizeJson(payload));
}

function digest(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

// Prototype-only keys persist in the mode-0600 state file so a receiver can replay
// the original signed acknowledgement after either simulated VASP restarts.
function createKeys() {
  const keys = {};
  for (const [role, type] of Object.entries({ sender: "ed25519", receiver: "ed25519", encrypt: "x25519", decrypt: "x25519" })) {
    keys[role] = crypto.generateKeyPairSync(type).privateKey.export({ type: "pkcs8", format: "pem" });
  }
  return keys;
}

function createVaspPair({ keys = createKeys(), receipts = {}, seenMessageIds = [], onSeenMessageIdsChange = () => {}, onReceipt = () => {}, receiverLabel = "VASP_B" } = {}) {
  const sender = crypto.createPrivateKey(keys.sender);
  const receiver = crypto.createPrivateKey(keys.receiver);
  const seen = new Set(seenMessageIds);
  function derive(privatePem, peerPem) {
    const shared = crypto.diffieHellman({ privateKey: crypto.createPrivateKey(privatePem), publicKey: crypto.createPublicKey(peerPem) });
    return Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from("prototype-travel-rule-v2"), 32));
  }
  const encryptionKey = derive(keys.encrypt, keys.decrypt);
  const decryptionKey = derive(keys.decrypt, keys.encrypt);
  function prepare(fields) {
    const payload = { ...fields, version: 2, messageId: crypto.randomUUID(), createdAt: new Date().toISOString() };
    return seal(payload);
  }
  function seal(payload) {
    const bytes = canonicalize(payload);
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey, nonce);
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return { payload, messageId: payload.messageId, hash: digest(bytes),
      signature: crypto.sign(null, bytes, sender).toString("base64"),
      encryptedPayload: { algorithm: "X25519-HKDF-SHA256-AES-256-GCM", ciphertext: ciphertext.toString("base64"),
        nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64") } };
  }
  function verifyEnvelope(envelope) {
    const decipher = crypto.createDecipheriv("aes-256-gcm", decryptionKey, Buffer.from(envelope.nonce, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    const bytes = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]);
    if (!crypto.verify(null, bytes, sender, Buffer.from(envelope.signature, "base64"))) throw Error("VASP A signature verification failed");
    const payload = JSON.parse(bytes.toString());
    if (!canonicalize(payload).equals(bytes)) throw Error("Noncanonical message");
    return { payload, bytes };
  }
  function receive(envelope) {
    const { payload, bytes } = verifyEnvelope(envelope);
    const hash = digest(bytes);
    const saved = receipts[payload.messageId];
    if (saved) {
      if (saved.payload.hash !== hash) throw Error("Conflicting message ID");
      return saved;
    }
    if (seen.has(payload.messageId)) throw Error("Replay detected");
    const ack = { accepted: true, by: receiverLabel, messageId: payload.messageId, hash, receivedAt: new Date().toISOString() };
    const receipt = { payload: ack, signature: crypto.sign(null, canonicalize(ack), receiver).toString("base64") };
    receipts[payload.messageId] = receipt;
    onReceipt(payload.messageId, receipt);
    seen.add(payload.messageId);
    onSeenMessageIdsChange([...seen]);
    return receipt;
  }
  function verifyAcknowledgement(ack) {
    return ack?.payload?.accepted === true && crypto.verify(null, canonicalize(ack.payload), receiver, Buffer.from(ack.signature, "base64"));
  }
  function verifyBinding(message, expected) {
    const { payload, signature, acknowledgement: ack } = message;
    const bytes = canonicalize(payload);
    if (!ack || !verifyAcknowledgement(ack) || ack.payload.messageId !== payload.messageId ||
        message.messageId !== payload.messageId || ack.payload.hash !== message.hash || digest(bytes) !== message.hash ||
        !crypto.verify(null, bytes, sender, Buffer.from(signature, "base64")) ||
        Object.keys(expected).some(k => !canonicalize(payload[k]).equals(canonicalize(expected[k])))) throw Error("Travel Rule binding mismatch");
  }
  async function exchange(fields) {
    const message = prepare(fields);
    message.acknowledgement = receive({ ...message.encryptedPayload, signature: message.signature });
    verifyBinding(message, fields);
    return message;
  }
  return { prepare, seal, receive, verifyEnvelope, verifyAcknowledgement, verifyBinding, exchange,
    acceptDuplicate(id) { if (seen.has(id) || receipts[id]) throw Error("Replay detected"); seen.add(id); },
    getReceipt(id) { return receipts[id] || null; } };
}

module.exports = { createVaspPair, createKeys, canonicalize, canonicalizeJson };
