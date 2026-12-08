# AgentPay Compliance Profile v1

The deployed proof-required profile, public inputs, retry rules, and current trust assumptions are specified in [the ZK proof format](../docs/zk-proof-format-v1.md). This document is the open-format draft for third-party compliance tools and verifiers. It combines the AgentPay mandate, 402 PaymentIntent, Travel Rule evidence, and payment receipt into a public format that can be verified independently.

## Goals

A third party can verify the following without trusting the local API:

- Principal mandate signature.
- Merchant PaymentIntent signature.
- VASP A/B attestations.
- Travel Rule payload hash.
- Binding among payment ID, invoice ID, and transaction reference.
- The `PaymentSettled` event and on-chain receipt.

## Objects

```text
DelegationMandate
PaymentIntent
VaspAttestation
TravelRuleEvidence
PaymentReceipt
SettlementInput
Ivms101Payload
```

JSON Schemas for these objects are in `schemas/`.

## Profile Version

```text
profile = "agentpay-v1"
schemaVersion = 1
```

## Object Relationships

```text
DelegationMandate
    -> mandateHash

PaymentIntent
    -> paymentIntentHash
    -> travelRulePayloadHash

Ivms101Payload
    -> canonical JSON
    -> SHA-256
    -> travelRulePayloadHash

paymentId
    -> chainId + payment contract + intent fields + mandateHash

VaspAttestation
    -> paymentIntentHash
    -> transactionReference = paymentId
    -> travelRulePayloadHash
    -> messageIdHash

PaymentReceipt
    -> PaymentSettled event
    -> invoiceId, mandateHash, paymentId
```

## Canonicalization

Use the following rules:

1. Sort object keys in UTF-8 lexicographic order.
2. Preserve array order.
3. Encode numbers as decimal strings.
4. Normalize strings with NFC.
5. Reject duplicate keys, NaN, and undefined values.

The reference implementation is in `src/ivms101/canonicalize.js`.

## Field Mapping

### DelegationMandate and AP2/x402

| AgentPay field | External concept |
| --- | --- |
| principal | AP2 principal |
| agent | delegated agent |
| perTransactionLimit | AP2 spending limit |
| dailyLimit | AP2 daily limit |
| recipientAllowlist | allowed beneficiaries |
| validFrom / validUntil | mandate window |
| nonce | AP2 mandate version |
| paymentRailHash | `agentpay-402-v1` |

### PaymentIntent and x402

| AgentPay field | x402 concept |
| --- | --- |
| invoiceId | payment request ID |
| merchant | merchant identity |
| payee | recipient address |
| amount | x402 amount |
| resourceHash | protected resource |
| travelRulePayloadHash | Travel Rule evidence |
| travelRuleProfileHash | IVMS101 profile |

### Ivms101Payload and IVMS101

| AgentPay field | IVMS101 concept |
| --- | --- |
| originator | originator person/account |
| beneficiary | beneficiary person/account |
| originatingVasp | originating VASP |
| beneficiaryVasp | beneficiary VASP |
| transaction.transactionReference | transaction reference |
| transaction.asset | asset |
| transaction.amount | amount |
| agent.agentId | supplementary agent identity |
| agent.taskId | supplementary task ID |
| agent.mandateVersion | supplementary mandate version |

## Public Evidence

Public on-chain evidence should contain only:

```text
travelRulePayloadHash
transactionReference
paymentIntentHash
mandateHash
VASP A/B attestation hashes
complianceProofHash
```

Identity plaintext appears only in encrypted exchange between VASPs.

## Third-Party Verifier

Reference implementation:

```text
verifier/agentpay-verify.js
```

It checks the mandate, merchant, VASP attestations, Travel Rule hash, payment ID binding, and on-chain receipt without relying on the local API.

## Extension Rules

New fields must be backward compatible:

- Increase `schemaVersion`.
- Update the JSON Schema.
- Add test vectors.
- Keep old verifiers able to ignore unknown optional fields while rejecting missing mandatory fields.
