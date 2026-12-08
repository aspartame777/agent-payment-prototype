# AgentPay

AgentPay is a local prototype developed for MSBD5017. It combines Topic 6, Travel Rule records, with Topic 7, bounded payments delegated by an agent to a merchant.

A principal first signs a payment mandate. The agent then requests an HTTP 402 quote for a paid API. Two simulated VASPs exchange signed and encrypted identity records off chain. The payment contract checks the mandate, VASP attestations, and Groth16 proof before transferring pUSD and recording the Travel Rule hash. Retries reuse the original payment identifier, and settled payments return the original receipt.

## Requirements

- Node.js, npm, and pnpm.
- macOS with Node.js 24.22.1 and pnpm 12.26.0 was used for validation.
- Bash, `curl`, and a web browser.
- `openssl` is required only when regenerating ZK materials.
- Ports **3000** and **8545** must be available. Installation and the initial Solidity 0.8.24 compiler download require network access.

## Install and Compile

From the project root:

```bash
pnpm install --frozen-lockfile
npm run compile
```

The repository includes the Groth16 verifier, WASM circuit, proving key, and test vectors required for normal operation. Regenerating these materials is optional:

```bash
npm run setup:zk
```

Regeneration updates the local proof artifacts, generated verifier, and test vectors, so the contracts must be redeployed afterward.

## Run the Local Demo

```bash
./start-demo.sh
```

The script starts Hardhat with chain ID **31337**, deploys pUSD, the delegation registry, VASP registry, proof verifier, and payment contract, and then starts the API. It also registers signed mandates for nine test principals.

Open:

```text
http://127.0.0.1:3000/
```

Keep the launcher terminal running.

The web interface supports:

- **Custom test payments.** Select a principal, a whitelisted recipient, and an amount. The default mandate has eight recipient options, a 25 pUSD per-transaction limit, and a 100 pUSD daily limit. Daily spending is calculated in Hong Kong time by principal and token.
- **Paid API report.** Request an HTTP 402 quote, confirm payment, and retrieve the report. The default quote is 2 pUSD payable to Finley Rhodes. The same payment ID and Travel Rule hash can be compared before and after settlement.
- **Rejection and revocation tests.** Test an invalid proof, revoke an authorization, attempt to settle the original quote, or test the recipient whitelist. Signing a new mandate replaces the previous mandate while preserving the amount already spent that day.

Press **Ctrl+C** to stop the API and Hardhat node. A new launch creates a fresh temporary chain and deployment.

## Run the Tests

```bash
npm test
npm run test:restart
```

`npm test` covers mandate replacement, limits, revocation, expired quotes, IVMS101 exchange, ZK proof verification, and payment retries. `npm run test:restart` starts separate Hardhat and API processes and checks interruption before broadcast and loss of the RPC response after the node accepts a transaction.

## Code Structure

| Path | Contents |
| --- | --- |
| [`public/`](public) | Browser demo, accounts, payment actions, and audit views |
| [`src/`](src) | Node.js API, 402 quotes, agent submission, VASP exchange, and local state |
| [`contracts/`](contracts) | Delegation registry, VASP registry, ZK verifier, pUSD, and settlement contracts |
| [`circuits/`](circuits), [`zk-artifacts/`](zk-artifacts) | Customer-membership circuit and proof materials |
| [`schemas/`](schemas), [`spec/`](spec), [`verifier/`](verifier) | Payment data formats and independent verification tools |
| [`scripts/`](scripts), [`test/`](test) | Deployment, test authorization, failure recovery, and evaluation |

## Evidence and Scope

- [ZK proof format](docs/zk-proof-format-v1.md)
- [Evaluation results](reports/zk-evaluation.md)
- [Threat model](docs/threat-model.md)
- [Open standard](spec/agentpay-standard-v1.md)

The web interface can export a public verification credential. After settlement, verify it against the current local chain with:

```bash
node verifier/agentpay-verify.js <credential.json> deployments.json
```

Identity plaintext stays off chain. The prototype uses synthetic identities, simulated VASPs, and pUSD with no real value. The ZK proof verifies membership in registered synthetic customer sets; the registry operator remains responsible for the accuracy of enrollment data.

The main demo runs on local Hardhat. An earlier adapted build also validated core settlement on a separate local HKChain EVM using pUSD. Public testnet deployment and external VASP interoperability remain future work.
