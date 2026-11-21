const { ethers } = require("ethers");
const { createVaspPair, createKeys } = require("./travel-rule");
const { PolicyError } = require("./policy");

// Hardhat's public development mnemonic. Only the local emulator is supported.
const DEMO_PHRASE = "test test test test test test test test test test test junk";
function localAgent(address, provider, phrase = process.env.DEMO_MNEMONIC || DEMO_PHRASE) {
  const signer = ethers.HDNodeWallet.fromPhrase(phrase, "", "m/44'/60'/0'/0/2").connect(provider);
  if (signer.address !== ethers.getAddress(address)) throw Error("Configured local agent does not match this deployment");
  return signer;
}

function createPayments({ store, policy, authorizations, registry, token, signer, principalSigner, chainId, hooks = {} }) {
  const state = store.get();
  const requests = state.paymentRequests;
  state.vaspKeys ||= createKeys();
  state.vaspReceipts ||= {};
  const flush = () => store.update(() => {});
  flush();
  const vasp = createVaspPair({ keys: state.vaspKeys, receipts: state.vaspReceipts, seenMessageIds: state.seenMessageIds, onReceipt: flush });
  const active = new Set();
  let nextNonce = Object.values(requests).reduce((next, r) => r.rawTransaction ? Math.max(next, r.nonce + 1) : next, 0);
  let signerQueue = Promise.resolve();
  function event(r, type, details = {}) {
    r.updatedAt = new Date().toISOString();
    state.auditEvents.push({ paymentId: r.paymentIdText, type, details, at: r.updatedAt });
  }
  function binding(r) {
    return { paymentId: r.paymentId, principalRef: r.principal, recipientRef: r.recipient,
      originatorName: r.originatorName, beneficiaryName: r.beneficiaryName,
      agent: signer.address, amountUnits: r.amountUnits, asset: token.target, registry: registry.target, chainId,
      mandateVersion: r.mandateVersion, expiresAt: r.expiresAt };
  }
  function checkMandate(r) {
    const current = authorizations.get(r.principalIndex);
    if (!current || current.revoked || current.id !== r.mandateVersion || current.principal !== r.principal.toLowerCase())
      throw new PolicyError("AUTH_REVOKED", "Mandate revoked or replaced");
    if (Date.now() >= current.expiresAt || current.expiresAt !== r.expiresAt)
      throw new PolicyError("AUTH_EXPIRED", "Mandate expired");
  }
  function reject(r, error) {
    if (r.reservationActive) {
      const legacyKey = authorizations.get(r.principalIndex)?.principal + ":" + r.reservationDay;
      policy.release(r.spendKey || legacyKey, r.amount);
    }
    r.reservationActive = false;
    r.status = "REJECTED";
    r.httpStatus = error instanceof PolicyError ? 403 : 400;
    r.error = { paymentId: r.paymentIdText, error: error.code || "PAYMENT_FAILED", message: error.shortMessage || error.message };
    event(r, "REJECTED", r.error);
    flush();
  }
  function begin({ key, fingerprint, principal, recipient, amount, amountUnits }) {
    const mandate = authorizations.get(principal.index);
    const id = ethers.hexlify(ethers.randomBytes(16));
    const r = { idempotencyKey: key, fingerprint, paymentIdText: id, paymentId: ethers.id(id),
      principalIndex: principal.index, recipientIndex: recipient.index, principal: principal.address,
      recipient: recipient.address, originatorName: principal.name, beneficiaryName: recipient.name,
      amount, amountUnits: String(amountUnits), mandateVersion: mandate.id, expiresAt: mandate.expiresAt,
      status: "RESERVED", createdAt: new Date().toISOString() };
    Object.defineProperty(requests, key, { value: r, enumerable: true, writable: true, configurable: true });
    try {
      const reservation = policy.check({ authorization: mandate, principal: principal.address, recipient: recipient.address, amount });
      reservation.reserve();
      r.spendKey = reservation.spendKey;
      r.reservationActive = true;
      event(r, "POLICY_PASSED", { mandateVersion: mandate.id, expiresAt: mandate.expiresAt, spendKey: r.spendKey, amount });
      r.message = vasp.prepare(binding(r));
      r.travelRuleHash = "0x" + r.message.hash;
      r.messageId = r.message.messageId;
      flush();
    } catch (e) { reject(r, e); }
    return r;
  }
  function review(r, reason) {
    r.status = "REVIEW";
    event(r, "REVIEW", { reason });
    flush();
  }
  function args(r) {
    return [r.paymentId, r.principal, r.recipient, token.target, BigInt(r.amountUnits), r.travelRuleHash, ethers.id(r.mandateVersion)];
  }
  async function commit(r) {
    const tx = await registry.payAndRecord.populateTransaction(...args(r));
    const populated = await signer.populateTransaction(tx);
    // The RPC pending nonce can lag a committed transaction whose response was lost.
    populated.nonce = Math.max(populated.nonce, nextNonce);
    const raw = await signer.signTransaction(populated);
    vasp.verifyBinding(r.message, binding(r));
    if (r.travelRuleHash !== "0x" + r.message.hash) throw Error("Payload digest mismatch");
    checkMandate(r);
    // No await between the final mandate check and the durable settlement decision.
    r.rawTransaction = raw;
    r.nonce = populated.nonce;
    nextNonce = r.nonce + 1;
    r.transactionHash = ethers.keccak256(raw);
    r.status = "PENDING";
    event(r, "SETTLEMENT_COMMITTED", { transactionHash: r.transactionHash, mandateVersion: r.mandateVersion });
    flush();
  }
  async function reconcile(r, resend) {
    const provider = signer.provider;
    let receipt = r.transactionHash && await provider.getTransactionReceipt(r.transactionHash);
    if (!receipt && resend && r.rawTransaction && !await provider.getTransaction(r.transactionHash)) {
      await hooks.beforeBroadcast?.(r);
      const tx = await provider.broadcastTransaction(r.rawTransaction);
      await hooks.afterBroadcast?.(r);
      // Pending transactions can be polled on a subsequent request.
      receipt = await provider.getTransactionReceipt(tx.hash);
    }
    if (receipt?.status === 0) return reject(r, Error("Settlement reverted"));
    const record = await registry.payments(r.paymentId);
    if (record.timestamp === 0n) return;
    if (!r.message) {
      // An old pending request has no signed binding evidence. Never upgrade it to verified.
      return review(r, "Legacy payment lacks signed evidence");
    }
    if (!receipt) return;
    try { vasp.verifyBinding(r.message, binding(r)); }
    catch (error) { return review(r, error.message); }
    const equal = r.travelRuleHash === "0x" + r.message.hash && record.principal === r.principal && record.recipient === r.recipient && record.agent === signer.address &&
      record.amount === BigInt(r.amountUnits) && record.token === token.target &&
      record.travelRuleHash === r.travelRuleHash && record.authorizationIdHash === ethers.id(r.mandateVersion);
    if (!equal || !receipt.logs.some(log => {
      if (log.address.toLowerCase() !== registry.target.toLowerCase()) return false;
      const parsed = registry.interface.parseLog(log);
      return parsed?.name === "PaymentRecorded" && parsed.args.paymentId === r.paymentId;
    })) {
      return review(r, "Settlement binding mismatch");
    }
    r.result = { paymentId: r.paymentIdText, chainPaymentId: r.paymentId, transactionHash: receipt.hash,
      travelRuleHash: r.travelRuleHash, messageId: r.messageId, principal: r.principal, recipient: r.recipient, status: "CONFIRMED" };
    r.status = "CONFIRMED";
    r.reservationActive = false;
    event(r, "CONFIRMED", { txHash: receipt.hash });
    flush();
  }
  async function progress(r, submit = true) {
    if (active.has(r) || ["REJECTED", "CONFIRMED", "REVIEW"].includes(r.status)) return;
    active.add(r);
    try {
      if (r.status === "PROCESSING") { r.status = "UNKNOWN"; flush(); } // legacy indeterminate send
      if (["PENDING", "UNKNOWN"].includes(r.status)) { await reconcile(r, submit); return; }
      if (!submit) return;
      checkMandate(r);
      if (r.status === "RESERVED") {
        const ack = vasp.receive({ ...r.message.encryptedPayload, signature: r.message.signature });
        // A transport failure after receipt leaves the sender's outbox intact.
        if (await hooks.dropAck?.(r)) { event(r, "ACK_MISSING"); flush(); return; }
        r.message.acknowledgement = ack;
        vasp.verifyBinding(r.message, binding(r));
        r.status = "ACKED";
        event(r, "TRAVEL_RULE_VERIFIED", { messageId: r.messageId, hash: r.message.hash, acknowledgementVerified: true });
        flush();
      }
      await hooks.afterAck?.(r);
      checkMandate(r);
      const principal = await principalSigner(r.principalIndex);
      if (await token.balanceOf(r.principal) < BigInt(r.amountUnits)) throw Error("Insufficient pUSD");
      if (await token.allowance(r.principal, registry.target) < BigInt(r.amountUnits))
        await (await token.connect(principal).approve(registry.target, ethers.MaxUint256)).wait();
      const task = signerQueue.then(() => commit(r));
      signerQueue = task.catch(() => {});
      await task;
      await reconcile(r, true);
    } catch (e) {
      if (["PENDING", "UNKNOWN"].includes(r.status)) {
        r.status = "UNKNOWN"; event(r, "SETTLEMENT_UNCERTAIN", { reason: e.shortMessage || e.message }); flush();
      } else reject(r, e);
    } finally { active.delete(r); }
  }
  return { begin, progress };
}
module.exports = { createPayments, localAgent };
