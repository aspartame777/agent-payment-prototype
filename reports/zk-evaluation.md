# AgentPay Proof-Required Evaluation

The benchmark used three independent local Hardhat deployments with 30 distinct invoices per round. It recorded 90 settlements and retried each payment once, checking the principal balance, payment reference, and evidence hash.

Both arms used separate instances of the same authorization registry, identical signed mandate terms, the same agent, recipient, token, and a sequential 1 pUSD workload. The direct arm consumed authorization and transferred tokens only; its VASP byte count was zero. The full arm included quoting, persistence, proof generation, and settlement. HTTP round-trip time was excluded.

The table summarizes 90 observations. P95 uses the nearest-rank method. Latency includes local runtime and node overhead. Independent verifier calls and settlement were timed separately; settlement includes on-chain verifier execution.

| Metric | Unit | Median | P95 |
| --- | --- | ---: | ---: |
| Direct payment | ms | 0.734 | 0.824 |
| Direct payment | gas | 115,518 | 115,518 |
| Full payment | ms | 736.119 | 756.030 |
| Mandate signing | ms | 0.315 | 0.350 |
| Mandate verification | ms | 1.111 | 1.241 |
| Encrypted exchange | ms | 1.653 | 2.386 |
| VASP message and acknowledgement | bytes | 4,684 | 4,684 |
| Groth16 proof generation | ms | 714.511 | 732.745 |
| Independent verifier call | ms | 2.013 | 2.371 |
| Independent verifier call estimate | gas | 298,710 | 298,734 |
| Quote and proof generation | ms | 722.188 | 742.289 |
| Settlement and confirmation | ms | 13.670 | 17.069 |
| Full settlement transaction | gas | 813,228 | 813,282 |
| Proof envelope | bytes | 704 | 704 |

Before the first valid settlement in each round, the test submitted an empty proof and a damaged proof. State was reloaded after settlement. API interruption and recovery can be reproduced with `npm run test:restart`.

[Round 1](zk-round-1.json) · [Round 2](zk-round-2.json) · [Round 3](zk-round-3.json)
