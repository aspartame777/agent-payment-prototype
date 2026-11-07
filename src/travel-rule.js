const {
  createCipheriv,
  createDecipheriv,
  createHash,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign,
  verify
} = require("node:crypto");

function canonicalize(payload) {
  const ordered = Object.fromEntries(Object.keys(payload).sort().map((key) => [key, payload[key]]));
  return Buffer.from(JSON.stringify(ordered));
}

function createVaspPair({ seenMessageIds: persistedIds = [], onSeenMessageIdsChange = () => {} } = {}) {
  const senderSigning = generateKeyPairSync("ed25519");
  const receiverSigning = generateKeyPairSync("ed25519");
  const senderEncryption = generateKeyPairSync("x25519");
  const receiverEncryption = generateKeyPairSync("x25519");
  const seenMessageIds = new Set(persistedIds);
  function deriveKey(privateKey, publicKey) {
    const shared = diffieHellman({ privateKey, publicKey });
    return Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from("prototype-travel-rule-v1"), 32));
  }

  function verifyEnvelope(envelope) {
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(receiverEncryption.privateKey, senderEncryption.publicKey), Buffer.from(envelope.nonce, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    const bytes = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final()
    ]);
    const signature = Buffer.from(envelope.signature, "base64");
    if (!verify(null, bytes, senderSigning.publicKey, signature)) throw new Error("VASP A signature verification failed");
    let payload;
    try { payload = JSON.parse(bytes.toString("utf8")); }
    catch { throw new Error("VASP B payload is invalid JSON"); }
    if (!canonicalize(payload).equals(bytes)) throw new Error("VASP B payload is not canonical");
    if (seenMessageIds.has(payload.messageId)) throw new Error("Replay detected");
    seenMessageIds.add(payload.messageId);
    onSeenMessageIdsChange([...seenMessageIds]);
    return { payload, bytes };
  }

  function verifyAcknowledgement(acknowledgement) {
    const bytes = canonicalize(acknowledgement.payload);
    return verify(null, bytes, receiverSigning.publicKey, Buffer.from(acknowledgement.signature, "base64"));
  }

  return {
    async exchange({ paymentId, principalRef, recipientRef, amount, asset }) {
      const messageId = randomUUID();
      const payload = { version: 1, messageId, paymentId, principalRef, recipientRef, amount, asset, createdAt: new Date().toISOString() };
      const bytes = canonicalize(payload);
      const signature = sign(null, bytes, senderSigning.privateKey);
      const encryptionKey = deriveKey(senderEncryption.privateKey, receiverEncryption.publicKey);
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce);
      const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const envelope = {
        ciphertext: ciphertext.toString("base64"),
        nonce: nonce.toString("base64"),
        authTag: authTag.toString("base64"),
        signature: signature.toString("base64")
      };
      const { payload: receivedPayload, bytes: receivedBytes } = verifyEnvelope(envelope);
      if (!receivedBytes.equals(bytes) || receivedPayload.messageId !== messageId) throw new Error("VASP B payload mismatch");
      const acknowledgementPayload = { accepted: true, by: "VASP_B", messageId, receivedAt: new Date().toISOString() };
      const acknowledgementSignature = sign(null, canonicalize(acknowledgementPayload), receiverSigning.privateKey);
      const acknowledgement = { payload: acknowledgementPayload, signature: acknowledgementSignature.toString("base64") };
      if (!verifyAcknowledgement(acknowledgement)) throw new Error("VASP B acknowledgement signature verification failed");
      return {
        messageId,
        payload,
        signature: signature.toString("base64"),
        encryptedPayload: {
          algorithm: "X25519-HKDF-SHA256-AES-256-GCM",
          ciphertext: ciphertext.toString("base64"),
          nonce: nonce.toString("base64"),
          authTag: authTag.toString("base64")
        },
        hash: createHash("sha256").update(bytes).digest("hex"),
        acknowledgement
      };
    },
    verifyEnvelope,
    verifyAcknowledgement,
    acceptDuplicate(messageId) {
      if (seenMessageIds.has(messageId)) throw new Error("Replay detected");
      seenMessageIds.add(messageId);
    }
  };
}

module.exports = { createVaspPair, canonicalize };
