# AgentPay Protocol v1

The deployed proof-required profile, public inputs, retry rules and current trust assumptions are specified in [the ZK profile](../docs/zk-proof-format-v1.md). The sections below describe the original v1 baseline.


This document is the frozen interface contract for the next implementation
phase. Two people can develop against it independently. Do not change the
types, fields, hashes, error codes, or state machine without first bumping
`schemaVersion` and the EIP-712 `version`, then updating every test vector.

## EIP-712 domain

All signatures use the EIP-712 domain:

```text
name = "AgentPay"
version = "1"
chainId = active chain id
verifyingContract = the contract named in the object-specific rule below
```

Three separate typed-data objects are signed.

### DelegationMandate

Signed by the Principal.

Verifying contract: `DelegationRegistry`.

```text
DelegationMandate(
    uint64 schemaVersion,
    address principal,
    address agent,
    address token,
    uint256 perTransactionLimit,
    uint256 dailyLimit,
    uint64 validFrom,
    uint64 validUntil,
    uint64 nonce,
    bytes32 allowlistHash,
    bytes32 paymentRailHash
)
```

Field rules:

- `schemaVersion` must equal `1`.
- `principal` is the token source and the only party allowed to revoke.
- `agent` is the only party allowed to call `consume` through the payment contract.
- `token` is the stablecoin accepted by this mandate.
- `perTransactionLimit` and `dailyLimit` are integer base units of the token.
- `validFrom` and `validUntil` are Unix seconds.
- `nonce` must increase for every new mandate from the same Principal.
- `allowlistHash` is the canonical hash of the sorted recipient set.
- `paymentRailHash` must equal `keccak256("agentpay-402-v1")`.

### PaymentIntent

Signed by the Merchant or resource provider.

Verifying contract: `AgentPayPayment`.

```text
PaymentIntent(
    uint64 schemaVersion,
    bytes32 invoiceId,
    address merchant,
    address payee,
    address token,
    uint256 amount,
    uint64 expiresAt,
    bytes32 resourceHash,
    bytes32 travelRulePayloadHash,
    bytes32 travelRuleProfileHash
)
```

Field rules:

- `invoiceId` is unique for one merchant and one resource request.
- `payee` is the token recipient on chain.
- `amount` is integer base units and must match the Travel Rule payload amount.
- `expiresAt` is Unix seconds.
- `resourceHash` identifies the resource unlocked by this payment.
- `travelRulePayloadHash` is the canonical Travel Rule payload hash.
- `travelRuleProfileHash` must equal `keccak256("IVMS101-MANDATORY-v1")`.

### VaspAttestation

Signed separately by the originating VASP and the beneficiary VASP.

Verifying contract: `VaspRegistry`.

```text
VaspAttestation(
    uint64 schemaVersion,
    bytes32 vaspId,
    bytes32 paymentIntentHash,
    bytes32 transactionReference,
    bytes32 travelRulePayloadHash,
    bytes32 messageIdHash
)
```

Field rules:

- `vaspId` must be registered and active in `IVaspRegistry`.
- `paymentIntentHash` is the EIP-712 hash of `PaymentIntent`.
- `transactionReference` equals the derived `paymentId`.
- `travelRulePayloadHash` equals the hash stored in the intent.
- `messageIdHash = keccak256(abi.encodePacked(utf8MessageId))`.

### Solidity bundle types

These types are ABI structures only. They are not independent EIP-712 primary
types.

```text
SignedVaspAttestation {
    VaspAttestation attestation;
    bytes signature;
}

SettlementInput {
    PaymentIntent intent;
    bytes merchantSignature;
    bytes32 mandateHash;
    SignedVaspAttestation attestationA;
    SignedVaspAttestation attestationB;
    bytes complianceProof;
}
```

## Canonical hashes

### Allowlist hash

`recipients` must be:

- Sorted in ascending address order.
- De-duplicated.

```text
allowlistHash = keccak256(abi.encodePacked(sortedRecipients))
```

`registerMandate` must reject any list that is unsorted, contains a duplicate,
or does not match the signed `allowlistHash`.

### Mandate hash

```text
mandateHash = EIP712.hashStruct(DelegationMandate)
```

### Payment intent hash

```text
paymentIntentHash = EIP712.hashStruct(PaymentIntent)
```

### Payment id

```text
paymentId = keccak256(abi.encode(
    chainId,
    agentPayPaymentAddress,
    schemaVersion,
    invoiceId,
    mandateHash,
    merchant,
    payee,
    token,
    amount,
    expiresAt,
    resourceHash,
    travelRuleProfileHash
))
```

`paymentId` is used as:

- The chain payment record key.
- The Travel Rule `transactionReference`.
- The idempotency key for the paid resource.

`travelRulePayloadHash` is intentionally excluded from `paymentId`. The payload
contains `paymentId` as its transaction reference, so including the payload
hash inside the id would create a circular dependency.

### Travel Rule payload hash

```text
travelRulePayloadHash = sha256(canonicalJson(travelRulePayload))
```

`canonicalJson` is the deep canonical form described below.

## Travel Rule data and canonicalization

Detailed identity data stays off chain. The chain stores only hashes and
commitments.

```text
on chain:
    travelRulePayloadHash
    transactionReference
    vaspA attestation
    vaspB attestation
    optional compliance proof hash

off chain:
    full IVMS101 record
    originator and beneficiary identifiers
    VASP identifiers
    messageId
    signatures and encrypted envelope
    acknowledgement
```

Canonical JSON rules:

1. Sort object keys lexicographically at every depth.
2. Preserve array order.
3. Use strings for numbers when a value can exceed JavaScript safe integers.
4. Do not allow `undefined`, `NaN`, or duplicate object keys.
5. Use UTF-8 encoding and NFC normalization for names.
6. Hash the canonical bytes exactly once.

Any change to the canonicalization function invalidates prior hashes and must
trigger a schema version bump.

## Daily limit and time

The daily bucket is Hong Kong time.

```text
day = (block.timestamp + 8 hours) / 1 days
```

`IDelegationRegistry.consume` must use `dayOf(block.timestamp)` and the
`dailySpent[mandateHash][day]` ledger. The daily amount is never reduced after
a confirmed settlement.

## Payment state machine

```text
request created
    -> RESERVED
    -> ACKED
    -> PENDING
    -> UNKNOWN        (broadcast result uncertain)
    -> CONFIRMED      (chain receipt matches)
    -> REJECTED       (deterministic failure)
    -> REVIEW         (evidence conflict, manual handling)
```

Rules:

- `RESERVED` means budget is reserved and the Travel Rule message is prepared.
- `ACKED` means VASP B returned a valid acknowledgement.
- `PENDING` means the signed transaction is persisted but not yet confirmed.
- `UNKNOWN` means the API cannot prove whether the node accepted the transaction.
- `CONFIRMED` and `REJECTED` are terminal for API state.
- `REVIEW` is terminal for API state and must not consume budget silently.
- A confirmed settlement must always reconcile with the chain record.

## 402 flow

1. Agent requests a resource.
2. The API returns HTTP 402 with a `PaymentIntent` and Merchant signature.
3. The VASPs exchange the Travel Rule payload and each return a signed
   `VaspAttestation`.
4. The Agent calls `IAgentPayPayment.settle`.
5. The contract verifies mandate, Merchant signature, both VASP attestations,
   amount, recipient, expiry, limits, and nonce.
6. The contract transfers the token and emits `PaymentSettled`.
7. The Agent retries the resource with the `paymentId`.
8. The API reads the chain event, verifies `resourceHash`, and returns the resource.

The API is a transport and resource layer. It must never be the final authority
for whether a mandate is valid or whether a payment happened.

## Frozen error surface

Solidity errors are declared in the interface files. Do not add parameters or
change error names without a schema version bump.

### DelegationRegistry

```text
InvalidPrincipalSignature
InvalidMandateSchema
MandateAlreadyRegistered
MandateAlreadyRevoked
MandateExpired
InvalidMandateWindow
AgentMismatch
RecipientNotAllowed
PerTransactionLimitExceeded
DailyLimitExceeded
PaymentNonceUsed
InvalidAllowlistEncoding
```

### AgentPayPayment

```text
InvalidMerchantSignature
InvalidIntentSchema
InvoiceExpired
InvoiceAlreadySettled
IntentMandateMismatch
VaspAttestationInvalid
TravelRuleBindingMismatch
ComplianceProofInvalid
```

### VaspRegistry

```text
VaspNotRegistered
VaspAlreadyRevoked
VaspRootNotActive
```

## Change policy

The following changes require a new protocol version:

- Adding, removing, or reordering a field in any struct.
- Changing a type hash name.
- Changing `paymentId` derivation.
- Changing canonicalization.
- Changing the daily day formula.
- Changing the 402 request or receipt binding.
- Changing any frozen error code.

Backward-compatible additions are:

- Adding a new endpoint.
- Adding a new event.
- Adding a new optional field to an off-chain document.
- Adding a new test vector.
