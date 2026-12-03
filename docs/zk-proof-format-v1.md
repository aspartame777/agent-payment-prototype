# AgentPay proof-required 402 profile

The HTTP scheme is `agentpay-402-zk-v1`. The deployment manifest identifies the proof-required payment and verifier addresses. The EIP-712 domain, types and payment reference retain their v1 encoding. The payment contract address separates this signing domain from the original deployment.

## Settlement and encoding

The HTTP challenge follows [the JSON Schema](../schemas/zk-challenge.json). Convert it into the contract's SettlementInput by pairing attestationA with signatureA and attestationB with signatureB in the two signed-attestation structs. The public proof envelope is the Ethereum ABI encoding of `(uint256[2] a,uint256[2][2] b,uint256[2] c,uint256[13] x,bytes32 messageIdHash)`. Coordinates use snarkjs Solidity calldata order. The envelope is exactly 704 bytes.

| Index in x | Meaning |
| --- | --- |
| 0, 1 | High and low 128-bit limbs of the EIP-712 intent struct hash |
| 2, 3 | High and low 128-bit limbs of paymentId |
| 4 | Token amount in smallest units, unsigned 252-bit |
| 5 | Token address as an unsigned 160-bit integer |
| 6, 7 | Originator and beneficiary commitments |
| 8, 9 | Current originator and beneficiary VASP roots |
| 10, 11 | Current registry epochs, unsigned 64-bit |
| 12 | Poseidon(1, paymentIdHigh, paymentIdLow) |

The handoff draft encoded each 256-bit hash in a single BN254 scalar. Two limbs preserve all 256 bits for any Keccak output. The payment identifier is already public. Deriving its nullifier directly gives the same value across proof randomness, credential rotation and restarts. This changes the handoff's 11-input verifier ABI and secret-based nullifier. Both changes are specific to the proof-required profile.

The depth-four Poseidon Merkle tree has 16 leaves with unused slots set to zero. Each customer leaf is Poseidon(customerIdHash, nameHash, documentHash, countryCode, accountRefHash, salt). Index direction 0 places the current node on the left. Text fields are UTF-8 Keccak-256 reduced modulo the BN254 scalar field. The demo customer ID is the literal prefix `customer:` followed by the checksum wallet address. National document IDs are synthetic, HK has numeric code 344, and each enrollment uses an independent random 31-byte salt.

The signed canonical Travel Rule payload contains both commitments, named roles and account references. Its SHA-256 digest appears in the signed intent and both VASP attestations. For this profile the signed attestation messageIdHash is keccak256(abi.encode(keccak256(UTF8(messageId)), originatorCommitment, beneficiaryCommitment)). The raw message ID hash is the last word of the envelope. The contract checks both signatures against this binding, compares the two root snapshots with their VASP registries, verifies Groth16, consumes the bounded mandate, marks the invoice and nullifier, and transfers the tokens atomically.

## Reconciliation and independent verification

The merchant offers premium-report at 2 pUSD. Register a principal-signed mandate through POST /api/v1/mandates. GET /api/v1/resource accepts an Idempotency-Key header. Reuse the same key and purchase parameters after a lost response. The server persists the signed, encrypted message with its invoice and original mandate before delivery. If interrupted before the challenge is saved, it reuses that exact envelope and VASP acknowledgement. Once the challenge is saved, retries also reuse the original proof. Changing its parameters produces HTTP 409. Expired unpaid challenges require a new purchase key. POST /api/v1/settle accepts the original challenge. A retry after settlement reads its chain receipt and compares the original evidence and proof hashes. GET /api/v1/resource?paymentId=... checks both settlement and the paid resource on-chain. The demo uses bearer payment references for report access.

A third party can save the public HTTP challenge and run `node verifier/agentpay-verify.js challenge.json deployments.json` against the trusted deployment through RPC_URL. It checks the parties' signatures, signed references, proof binding and the settled on-chain proof digest. An authorized VASP can supply the additional ivmsPayload to verify its canonical digest and identity mapping. The independent example at `examples/receipt-consumer.js` uses only the public challenge, the deployment manifest, the contract ABI and RPC. The private evidence lives under v1Evidence in the local service state file.

## Scope and reproduction

The circuit proves membership of two private synthetic customer openings against current VASP roots. Registry enrollment, control of root updates and accuracy of the enrolled identities are trust assumptions. The local demo co-hosts VASP roles and uses Hardhat test accounts. The public inputs include linkable customer commitments. Plaintext names, identification numbers, salts and Merkle paths stay off-chain.

The payment profile includes natural-person customers, a legal-person originator and legal-person VASPs. The AgentPay envelope adds the token, amount, transaction reference, supplementary task ID and mandate hash. At issuance and evidence verification the nested data is validated with the ivms101 2.0.0 IVMS101_2023Schema. Third-party tools may submit a standalone standard message, including modeled legal persons, intermediary paths and alternate names, to `node verifier/agentpay-verify.js --ivms101 identity.json`. [IVMS101 model](https://www.intervasp.org/)

The repository includes the classroom proving key, witness WASM and verification key in zk-artifacts. The emitted verifier is paired with those artifacts. Use npm run setup:zk to generate a fresh local ceremony and replace all four together. Recompile and redeploy afterwards. The setup is a single-machine demonstration ceremony. A synthetic public test vector is provided in test/vectors/zk-proof-v1.json. npm test runs the complete 402 flow, including negative and replay cases. npm run test:restart kills and restarts an actual API process on isolated ephemeral ports. npm run evaluate:zk measures three independent deployments with 30 payments each.

## IVMS101 account references

New messages encode `accountNumber` on each customer Person, for natural and
legal persons alike. The AgentPay parser preserves and validates this field
when applying the IVMS101.2023 library schema. It also verifies that the
account number matches the envelope's `accountRef`. Previously signed
messages with a role-level legal-person account retain their original
encoding for recovery and proof verification.

## Audit and broadcast recovery

`GET /api/v1/audit/:paymentId` returns the authorization check marker, invoice and
mandate references, VASP receipt time and message hash, settlement attempts,
transaction hash when prepared, and chain result. The endpoint serves demo audit
metadata. Its response omits identity payloads and signed raw transactions.

The API estimates and signs the settlement, then persists the signed transaction
before broadcasting. An unconfirmed submission retains its original nonce and
hash. Retrying checks the chain, then rebroadcasts the same bytes when needed.
An outstanding transaction blocks preparation of another transaction by the same
demo signer until the original is mined. The API uses HTTP 202 during review.
The local demonstration treats the Hardhat mined receipt as final.

`npm run test:restart` checks SIGKILL before broadcast and the loss of a JSON-RPC
broadcast response after the node accepted the transaction. Both checks restart
the real API, retry the original quote, and check the chain receipt, audit
transaction hash, evidence digest, and exact debit.

## IVMS101 and deployment validation

`npm test -- test/ivms101-interop.test.js` exercises encrypted exchange between
separate simulated service instances with two legal-person customers and an
intermediary VASP. It verifies receipt signatures, duplicate delivery, decrypted
field equality with the independent IVMS101 validator, and the matched digest.
The corporate 402 checkout uses the synthetic entity Example Commerce Limited
as the principal. Its local wallet signs the same bounded mandate as an
individual principal. VASP A sends the encrypted message to the intermediary.
The intermediary checks the signature and route, signs a receipt, and re-signs
and encrypts the unchanged canonical payload for VASP B with separate leg
keys. The service persists both signed acknowledgements and the second
encrypted envelope under the original message ID. The existing two endpoint
VASP attestations still bind the payment to the canonical payload hash.

Start a fresh local deployment, then run `PRINCIPAL_INDEX=10 npm run authorize:v1`.
Select the corporate principal in the demo and use the normal quotation,
settlement and audit buttons. The automated scenario is
`npm test -- test/corporate-402.test.js`. The simulated VASPs share the local
service process. External institution interoperability remains a separate
validation item.

The initial scope accepts a local EVM. A public testnet would require a chosen
network and RPC, funded testnet signers dedicated to deployment and the simulated
roles, configurable role addresses and chain ID, and a receipt confirmation
policy. The local wallet defaults derive from the published Hardhat mnemonic.
Collect the payment and mandate-revocation transaction references as acceptance
evidence after configuring those testnet dependencies.
