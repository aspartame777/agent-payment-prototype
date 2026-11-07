# AgentPay Prototype Evaluation

Generated: 2026-11-07T08:58:37.675Z
Environment: local Hardhat chain 31337; 10 samples per timing scenario; Node v24.22.1.

## Results

| Measure | Median | P95 / Outcome |
|---|---:|---:|
| Policy check | 0.007 ms | 0.105 ms p95 |
| Revoked authorization rejection | 0.004 ms | 0.004 ms p95 |
| VASP encrypt, exchange, decrypt, verify and acknowledge | 0.549 ms | 1.999 ms p95 |
| Serialized Travel Rule data | 1124 bytes | 1124 bytes p95 |
| Baseline ERC-20 transfer | 0.754 ms | 35344 gas median |
| Delegated payment plus Travel Rule | 1.806 ms | 227110 gas median |
| Added median latency / gas | 1.053 ms | 191766 gas |
| Policy scenarios | 10 allowed | 1 over-limit, 1 non-whitelisted, 1 revoked, 1 expired rejected |

## Method and Limits

- Synthetic local Hardhat measurements; not representative of public-chain or production VASP performance.
- Latency is wall-clock time in one local run; rerun multiple times and report variation for formal conclusions.
- Message size counts serialized synthetic payload, encrypted envelope, and signed acknowledgement; transport framing is excluded.
- This report measures the current prototype and does not establish legal compliance or production security.
