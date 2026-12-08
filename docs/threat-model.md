# AgentPay v1 Threat Model

The deployed proof-required profile, public inputs, retry rules, and current trust assumptions are specified in [the ZK proof format](zk-proof-format-v1.md). This document describes adversaries, trust boundaries, defenses, and residual risks in the local prototype. It does not establish production security or legal compliance.

## System Roles

```text
Principal
Agent
Merchant
VASP A
VASP B
Local API
DelegationRegistry
ProofRequiredPayment
VaspRegistry
```

## Trust Boundaries

The local API prepares quotes, coordinates signatures, generates evidence, and submits transactions. The payment contract is the final authority for delegation, payment binding, VASP attestations, proof verification, and fund transfer.

The prototype still relies on local test accounts, simulated VASPs, and a local operator. Registry operators control customer enrollment. The local state store is a prototype component, not a production coordination layer.

## Adversaries and Defenses

### 1. Compromised Agent

The agent can call only a registered mandate and must submit a recipient, amount, and nonce consistent with that mandate.

Defenses:

- The principal signs the EIP-712 mandate.
- The contract verifies the agent address.
- The contract enforces per-transaction and daily limits.
- The contract enforces recipient allowlists.
- The contract consumes a unique payment nonce and nullifier.

Residual risk:

- The agent can continue making small permitted payments until the daily budget is exhausted.
- The agent can make payments while the mandate remains active.

### 2. Compromised Local API

The API holds the local test mnemonic and can produce signatures for the demo roles.

Defenses:

- The contract still verifies the principal, merchant, and VASP signatures.
- The API cannot bypass the contract’s limits, allowlist, nonce, or nullifier checks.

Residual risk:

- An API with full control of test wallets can impersonate every simulated role.
- The demo automatically approves token allowance for the payment contract.
- The local API remains the principal trust assumption for the coursework environment.

### 3. Compromised Merchant Key

A merchant key can sign a false PaymentIntent.

Defenses:

- The contract verifies the merchant signature.
- The resource service checks the resource hash and payment ID.

Residual risk:

- A compromised merchant key can issue an arbitrary invoice.
- A production system needs key rotation and revocation.

### 4. Compromised VASP Key

A VASP key can sign a false attestation.

Defenses:

- `VaspRegistry` accepts only registered keys.
- The payment contract requires attestations from both VASPs.
- A VASP key can be revoked.

Residual risk:

- If both VASP keys are compromised, the compliance evidence is not trustworthy.
- VASP A and VASP B are simulated and have not established independent production key management.

### 5. Replay Attacks

An attacker replays an old envelope, quote, or settlement.

Defenses:

- Message IDs are stored in a replay set.
- Acknowledgements are stored by message ID.
- Mandate and payment nonces prevent duplicate use.
- Invoice IDs, payment IDs, proofs, and nullifiers can be consumed only once.

Residual risk:

- Cross-chain replay has not been tested.
- Cross-process replay between independently deployed services has not been tested.

### 6. Evidence Tampering

An attacker modifies ciphertext, signatures, acknowledgements, or off-chain evidence.

Defenses:

- AES-GCM authenticates encrypted payloads.
- Ed25519 authenticates VASP messages.
- EIP-712 authenticates VASP attestations.
- The contract checks the Travel Rule payload hash and Groth16 proof.

Residual risk:

- The contract verifies hashes and proofs, not the semantic truth of the private identity fields.
- A canonicalization change would change future hashes.

### 7. Privacy Risks

Identity plaintext must not be written on chain.

Current controls:

- The chain records a Travel Rule payload hash and public proof inputs.
- Identity plaintext and the private witness remain off chain.
- The ZK proof reveals customer commitments, roots, epochs, amount, asset, payment identifiers, and a nullifier.

Residual risk:

- Customer commitments can be linkable.
- Public proof inputs disclose which roots and epochs were used.
- The local API and test state contain synthetic identity data.

## Data Governance

### Stored Data

The local state store contains:

- Test VASP private keys.
- Synthetic identity fields.
- Mandates and quotes.
- Acknowledgements and audit events.
- Recovery journals.

### Recommended Controls

- Keep state files at mode `0600`.
- Treat all data as synthetic and replaceable.
- Never store real identities, real funds, or production keys.
- Delete local state under `data/` after a demo if it is not needed for reproduction.
- A multi-instance deployment requires database transactions and cross-process coordination.

## Proof Semantics

The project distinguishes three claims:

```text
Signature: a key holder asserted a statement.
Contract: the protocol constraints were enforced for the given inputs.
ZK proof: a private witness satisfies a defined predicate for the supplied commitments and roots.
```

None of these proves:

- that an identity is authentic in the real world;
- that full KYC or sanctions screening was complete;
- that a transaction complies with law;
- that the system is impossible to attack.

## Not Covered

- Real network man-in-the-middle attacks.
- Real VASP legal identities and LEIs.
- Cross-chain replay.
- Chain reorganization.
- Concurrent multi-instance coordination.
- Production key rotation and hardware protection.
- Full production-scale ZK deployment.
