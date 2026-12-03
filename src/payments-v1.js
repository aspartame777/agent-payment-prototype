const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("ethers");
const { createVaspPair, createKeys } = require("./travel-rule");
const { buildIvmsPayload, validateMandatory } = require("./ivms101");
const {
  hashMandate,
  hashPaymentIntent,
  computePaymentId,
  makeMandate,
  makePaymentIntent,
  makeVaspAttestation,
  messageIdHash,
  vaspId,
  signMandate,
  signPaymentIntent,
  signVaspAttestation
} = require("./protocol-v1");

const DEMO_PHRASE = "test test test test test test test test test test test junk";
const TOKEN_ABI = [
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)"
];

function walletForIndex(provider, index, phrase = process.env.DEMO_MNEMONIC || DEMO_PHRASE) {
  return ethers.HDNodeWallet.fromPhrase(phrase, "", `m/44'/60'/0'/0/${index}`).connect(provider);
}

function loadAbi(name) {
  const base = path.join(__dirname, "..", "artifacts", "contracts");
  const candidates = [
    path.join(base, `${name}.sol`, `${name}.json`),
    path.join(base, name, `${name}.json`)
  ];
  const artifactPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!artifactPath) throw new Error(`Artifact not found for ${name}`);
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  return artifact.abi;
}

async function createV1Payments({ deployments, provider, stateStore, observe, hooks = {} }) {
  const state = stateStore.get();
  state.v1VaspKeys ||= createKeys();
  state.v1VaspReceipts ||= {};
  stateStore.update(() => {});

  const vasp = createVaspPair({
    keys: state.v1VaspKeys,
    receipts: state.v1VaspReceipts,
    onReceipt: () => stateStore.update(() => {}),
    seenMessageIds: state.seenMessageIds || []
  });

  const relay = deployments.intermediaryVasp &&
    require("./vasp-relay").createVaspRelay(stateStore, deployments.intermediaryVasp, hooks);

  const chainId = Number(deployments.chainId);
  const paymentAddress = deployments.agentPayPayment;
  const registryAddress = deployments.delegationRegistry;
  const vaspRegistryAddress = deployments.vaspRegistry;

  const registry = new ethers.Contract(registryAddress, loadAbi("DelegationRegistry"), provider);
  const payment = new ethers.Contract(paymentAddress, loadAbi(deployments.complianceVerifier ? "ProofRequiredPayment" : "AgentPayPayment"), provider);
  const token = new ethers.Contract(deployments.token, TOKEN_ABI, provider);
  const agentWallet = walletForIndex(provider, 2);
  const merchantWallet = walletForIndex(provider, deployments.merchantIndex ?? 12);
  const vaspAWallet = walletForIndex(provider, deployments.vaspA?.signerIndex ?? 13);
  const vaspBWallet = walletForIndex(provider, deployments.vaspB?.signerIndex ?? 14);

  const zk = deployments.complianceVerifier ? require("./compliance") : null;
  const trees = zk && JSON.parse(fs.readFileSync(path.join(zk.directory, deployments.deploymentId + ".json")));
  const vasps = new ethers.Contract(vaspRegistryAddress, loadAbi("VaspRegistry"), provider);

  async function acceptMandate(principalIndex, mandate, signature, allowedRecipients) {
    const account = deployments.testAccounts.find(a => a.index === principalIndex && a.roles.includes("PRINCIPAL"));
    if (!account || account.address !== mandate.principal || mandate.agent !== agentWallet.address ||
        mandate.token !== deployments.token) throw Error("Invalid principal mandate");
    const recipients = require("./protocol-v1").sortAddresses(allowedRecipients || deployments.testAccounts
      .filter(a => a.roles.includes("RECIPIENT")).map(a => a.address));
    const mandateHash = hashMandate(mandate);
    const signer = ethers.verifyTypedData({name:"AgentPay",version:"1",chainId,verifyingContract:registryAddress},
      {DelegationMandate:require("./protocol-v1").TYPES.DelegationMandate}, mandate, signature);
    if (signer !== account.address) throw Error("Invalid principal signature");
    if ((await registry.mandate(mandateHash))[0].principal === ethers.ZeroAddress)
      await (await registry.connect(agentWallet).registerMandate(mandate, recipients, signature)).wait();
    const saved = {mandate, mandateHash, principalSignature:signature};
    stateStore.update(state => { (state.v1Mandates ||= {})[principalIndex] = saved; });
    return mandateHash;
  }

  async function mandateFor(principalIndex) {
    if (zk) {
      const saved = state.v1Mandates?.[principalIndex];
      if (!saved || !await registry.isMandateActive(saved.mandateHash)) throw Object.assign(Error("Active principal-signed mandate required"),{status:403});
      return saved;
    }
    const principalWallet = walletForIndex(provider, principalIndex);
    const principal = await principalWallet.getAddress();
    const agent = await agentWallet.getAddress();
    const recipients = (deployments.testAccounts || [])
      .filter((account) => account.roles.includes("RECIPIENT"))
      .map((account) => account.address);

    const mandate = makeMandate({
      principal,
      agent,
      token: deployments.token,
      perTransactionLimit: ethers.parseUnits("25", 6),
      dailyLimit: ethers.parseUnits("100", 6),
      validFrom: Math.floor(Date.now() / 1000) - 60,
      validUntil: Math.floor(Date.now() / 1000) + 3600,
      nonce: 1,
      recipients
    });

    const mandateHash = hashMandate(mandate);
    const existing = await registry.mandate(mandateHash);
    const signature = await signMandate(principalWallet, registryAddress, mandate);
    if (existing[0].principal !== ethers.ZeroAddress) {
      return { mandate, mandateHash, principalSignature: signature };
    }
    const sorted = require("./protocol-v1").sortAddresses(recipients);
    await (await registry.connect(agentWallet).registerMandate(mandate, sorted, signature)).wait();
    return { mandate, mandateHash, principalSignature: signature };
  }

  async function issue({ principalIndex, recipientIndex, amount, resourceHash, invoiceNonce, requestKey }) {
    const fields = JSON.stringify({principalIndex, recipientIndex, amount, resourceHash});
    let checkpoint = requestKey && state.v1Drafts?.[requestKey];
    if (checkpoint && checkpoint.fields !== fields)
      throw Object.assign(Error("Idempotency key belongs to another purchase"), {status:409});
    if (checkpoint && (await provider.getBlock("latest")).timestamp >= checkpoint.expiresAt)
      throw Object.assign(Error("Original quote expired. Use a new purchase key."), {status:410});
    const authorization = checkpoint?.authorization || await mandateFor(principalIndex);
    const { mandate, mandateHash, principalSignature } = authorization;
    if (checkpoint && !await registry.isMandateActive(mandateHash))
      throw Object.assign(Error("Original mandate is no longer active"), {status:403});
    const principal = deployments.testAccounts.find(a => a.index === principalIndex && a.roles.includes("PRINCIPAL"))?.address;
    const recipient = deployments.testAccounts.find(a => a.index === recipientIndex && a.roles.includes("RECIPIENT"))?.address;
    if (!principal || !recipient) throw Object.assign(Error("Unknown principal or recipient"),{status:422});
    const merchant = await merchantWallet.getAddress();
    const agent = await agentWallet.getAddress();
    const amountUnits = ethers.parseUnits(String(amount), 6);
    const expiresAt = checkpoint?.expiresAt ?? Math.floor(Date.now() / 1000) + 300;
    const invoiceId = checkpoint?.invoiceId || ethers.solidityPackedKeccak256(
      ["bytes32", "uint256"],
      [resourceHash, invoiceNonce]
    );

    const draftIntent = makePaymentIntent({
      invoiceId,
      merchant,
      payee: recipient,
      token: deployments.token,
      amount: amountUnits,
      expiresAt,
      resourceHash,
      travelRulePayloadHash: ethers.ZeroHash
    });

    const paymentId = computePaymentId(chainId, paymentAddress, draftIntent, mandateHash);
    const principalName = (deployments.testAccounts || []).find((a) => a.address === principal)?.name || "Synthetic Principal";
    const beneficiaryName = (deployments.testAccounts || []).find((a) => a.address === recipient)?.name || "Synthetic Beneficiary";
    const originatingVaspId = vaspId(deployments.vaspA?.label || "VASP-A");
    const beneficiaryVaspId = vaspId(deployments.vaspB?.label || "VASP-B");

    const ivmsPayload = buildIvmsPayload({
      originator: { name: principalName, accountRef: principal, address: principal },
      beneficiary: { name: beneficiaryName, accountRef: recipient, address: recipient },
      originatingVasp: { vaspId: originatingVaspId, vaspName: deployments.vaspA?.label || "VASP-A" },
      beneficiaryVasp: { vaspId: beneficiaryVaspId, vaspName: deployments.vaspB?.label || "VASP-B" },
      transaction: {
        transactionReference: paymentId,
        asset: deployments.token,
        amount: String(amountUnits),
        timestamp: checkpoint?.message.payload.transaction.timestamp || new Date().toISOString()
      },
      agent: { agentId: agent, taskId: `agentpay:${paymentId}`, mandateVersion: mandateHash }
    });
    const parties = zk && [trees[0].customers[principalIndex], trees[1].customers[recipientIndex]];
    if (zk) {
      if (parties.some(p => !p)) throw Error("Customer not enrolled");
      for (const [i, role] of ["originator","beneficiary"].entries()) {
        Object.assign(ivmsPayload[role], parties[i].identity, {customerCommitment: parties[i].commitment});
      }
    }
    if (checkpoint?.message.payload.intermediaryVasp)
      ivmsPayload.intermediaryVasp = checkpoint.message.payload.intermediaryVasp;
    else if (!checkpoint && relay && parties && parties[0].identity.entityType === "LEGAL_PERSON")
      ivmsPayload.intermediaryVasp = deployments.intermediaryVasp;
    if (zk) {
      // A retried delivery must retain its original signed representation.
      ivmsPayload.ivms101 = checkpoint?.message.payload.ivms101 ??
        require("./ivms101/model").toIvms101(ivmsPayload);
    }
    validateMandatory(ivmsPayload, Boolean(zk));
    const exchangeStart = performance.now();
    let message;
    const route = ivmsPayload.intermediaryVasp ? relay : null;
    if (requestKey || route) {
      if (!checkpoint) {
        checkpoint = {fields, authorization, invoiceId, expiresAt, paymentId, message:(route || vasp).prepare(ivmsPayload)};
        if (requestKey) stateStore.update(state => { (state.v1Drafts ||= {})[requestKey] = checkpoint; });
      }
      message = checkpoint.message;
      if (route) {
        const delivery = await route.deliver(message, ivmsPayload);
        message.acknowledgement = delivery.acknowledgement;
        if (observe) observe({relayWireBytes: Buffer.byteLength(JSON.stringify(delivery.forwarded)) +
          Buffer.byteLength(JSON.stringify(delivery.intermediaryAck))});
      } else {
        const acknowledgement = vasp.receive({...message.encryptedPayload, signature:message.signature});
        await hooks.afterVaspReceive?.();
        message.acknowledgement = acknowledgement;
        vasp.verifyBinding(message, ivmsPayload);
      }
      stateStore.update(() => {});
    } else {
      message = await vasp.exchange(ivmsPayload);
    }
    if (observe) observe({exchangeMs:performance.now()-exchangeStart,
      vaspWireBytes:Buffer.byteLength(JSON.stringify({...message.encryptedPayload,signature:message.signature})) +
        Buffer.byteLength(JSON.stringify(message.acknowledgement))});

    const travelRulePayloadHash = `0x${message.hash}`;
    const intent = makePaymentIntent({
      invoiceId,
      merchant,
      payee: recipient,
      token: deployments.token,
      amount: amountUnits,
      expiresAt,
      resourceHash,
      travelRulePayloadHash
    });

    const merchantSignature = await signPaymentIntent(merchantWallet, paymentAddress, intent);
    const intentHash = hashPaymentIntent(intent);
    const messageHash = messageIdHash(message.messageId);
    const msgIdHash = zk ? zk.bindMessage(messageHash, ...parties.map(p => p.commitment)) : messageHash;
    const snapshots = zk && await Promise.all([originatingVaspId, beneficiaryVaspId].map(id => vasps.vaspRoot(id)));
    const proofStart = performance.now();
    const complianceProof = zk && await zk.prove(intentHash, paymentId, intent, parties, snapshots, messageHash);

    await hooks.afterComplianceProof?.();
    if (observe) observe({proveMs:performance.now()-proofStart});
    const attestationA = makeVaspAttestation({
      vaspId: vaspId(deployments.vaspA?.label || "VASP-A"),
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash,
      messageIdHash: msgIdHash
    });
    const attestationB = makeVaspAttestation({
      vaspId: vaspId(deployments.vaspB?.label || "VASP-B"),
      paymentIntentHash: intentHash,
      transactionReference: paymentId,
      travelRulePayloadHash,
      messageIdHash: msgIdHash
    });
    const signatureA = await signVaspAttestation(vaspAWallet, vaspRegistryAddress, attestationA);
    const signatureB = await signVaspAttestation(vaspBWallet, vaspRegistryAddress, attestationB);

    return {
      principalIndex,
      complianceProof,
      intent,
      merchantSignature,
      mandateHash,
      mandate,
      principalSignature,
      paymentId,
      travelRulePayloadHash,
      messageId: message.messageId,
      ivmsPayload: message.payload,
      attestationA,
      signatureA,
      attestationB,
      signatureB
    };
  }

  async function settle(packageV1) {
    const expected = computePaymentId(chainId, paymentAddress, packageV1.intent, packageV1.mandateHash);
    if (expected !== packageV1.paymentId) throw Error("Payment reference mismatch");
    if (await payment.isSettled(expected)) {
      const recorded = await receipt(expected);
      if (recorded.travelRulePayloadHash !== packageV1.intent.travelRulePayloadHash ||
          (zk && recorded.complianceProofHash !== ethers.keccak256(packageV1.complianceProof)))
        throw Error("Conflicting evidence for settled payment");
      return expected;
    }
    const input = {
      intent: packageV1.intent,
      merchantSignature: packageV1.merchantSignature,
      mandateHash: packageV1.mandateHash,
      attestationA: { attestation: packageV1.attestationA, signature: packageV1.signatureA },
      attestationB: { attestation: packageV1.attestationB, signature: packageV1.signatureB },
      complianceProof: packageV1.complianceProof || "0x"
    };
    const principal = packageV1.mandate.principal;
    const connected = payment.connect(agentWallet);
    if (!zk) {
      const allowance = await token.allowance(principal, paymentAddress);
      if (allowance < BigInt(packageV1.intent.amount)) {
        const wallet = walletForIndex(provider, packageV1.principalIndex);
        await (await token.connect(wallet).approve(paymentAddress, ethers.MaxUint256)).wait();
      }
      await (await connected.settle(input)).wait();
      return expected;
    }

    const data = payment.interface.encodeFunctionData("settle", [input]);
    const journal = state.v1Transactions || {};
    let submission = journal[expected];
    if (submission?.outcome === "REVERTED") submission = undefined;
    if (submission && submission.data !== data)
      throw Error("Conflicting settlement submission");
    if (!submission) {
      for (const [paymentId, entry] of Object.entries(journal)) {
        if (paymentId === expected || entry.outcome) continue;
        const mined = await provider.getTransactionReceipt(entry.hash);
        if (!mined) throw Object.assign(Error("Retry the outstanding payment first"), {status: 409});
        recordOutcome(entry, mined);
      }
      // Populate estimates gas before committing to this nonce.
      const unsigned = await agentWallet.populateTransaction({to: paymentAddress, data});
      const raw = await agentWallet.signTransaction(unsigned);
      submission = {data, raw, hash:ethers.keccak256(raw), preparedAt:new Date().toISOString()};
      stateStore.update(state => { (state.v1Transactions ||= {})[expected] = submission; });
    }
    let mined = await provider.getTransactionReceipt(submission.hash);
    if (!mined) {
      await hooks.beforeSettlementBroadcast?.(submission.hash);
      stateStore.update(() => { submission.broadcastAttemptedAt = new Date().toISOString(); });
      try {
        const tx = await provider.broadcastTransaction(submission.raw);
        await hooks.afterSettlementBroadcast?.(tx.hash);
      } catch (error) {
        if (error.code !== "NONCE_EXPIRED") throw error;
      }
      mined = await provider.getTransactionReceipt(submission.hash);
    }
    if (!mined) throw Object.assign(Error("Settlement pending"), {status:202});
    recordOutcome(submission, mined);
    if (!mined.status) throw Object.assign(Error("Settlement reverted on-chain"), {status:422});
    return packageV1.paymentId;
  }

  function recordOutcome(submission, mined) {
    stateStore.update(() => {
      submission.outcome = mined.status ? "MINED" : "REVERTED";
      submission.blockNumber = mined.blockNumber;
    });
  }

  function rejectionReason(error) {
    const data = typeof error.data === "string" ? error.data : error.info?.error?.data;
    if (typeof data === "string") {
      for (const contract of [registry,payment]) {
        try {
          const decoded = contract.interface.parseError(data);
          if (decoded && decoded.name !== "Error") return decoded.name;
        } catch {}
      }
    }
    if (error.message === "Payment reference mismatch") return "PAYMENT_REFERENCE_MISMATCH";
    if (error.message.startsWith("Conflicting ")) return "EVIDENCE_CONFLICT";
    if (error.message === "Settlement reverted on-chain") return "ONCHAIN_REVERT";
    return "SETTLEMENT_REJECTED";
  }

  async function receipt(paymentId) {
    const record = await payment.payment(paymentId);
    return {
      paymentId,
      settled: record.amount !== 0n,
      invoiceId: record.invoiceId,
      mandateHash: record.mandateHash,
      principal: record.principal,
      agent: record.agent,
      merchant: record.merchant,
      recipient: record.recipient,
      token: record.token,
      amount: record.amount.toString(),
      travelRulePayloadHash: record.travelRulePayloadHash,
      transactionReference: record.transactionReference,
      complianceProofHash: record.complianceProofHash
    };
  }

  return { acceptMandate, issue, settle, receipt, rejectionReason, payment, registry, agentWallet, merchantWallet, vaspAWallet, vaspBWallet };
}

module.exports = { createV1Payments, walletForIndex };
