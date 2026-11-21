# 代理支付一致性实验

相同委托人、收款人、授权规则和请求金额，每组各 10 笔，交替执行。两组预先批准代币额度。直接组由代理 transferFrom，完整组经过 API 处理、文件持久化、VASP 交换和合约登记。时延包含本机处理与 Hardhat 自动出块，未计 HTTP 网络传输。Gas 差值包括登记成本。传输字节仅计序列化密文信封及签名 ACK。

| 路径 | 中位延迟 (ms) | P95 (ms) | 中位 Gas | VASP 字节/笔（中位） |
|---|---:|---:|---:|---:|
| direct | 0.493 | 0.729 | 38274 | 0 |
| full | 5.069 | 9.433 | 227110 | 1412 |

单模块中位耗时（ms）：策略检查 0.002，已撤销拒绝 0.003，VASP 交换 0.158。

| 场景 | 首次结果 | 最终结果 | 链上付款次数 | 额度净占用 (pUSD) |
|---|---|---|---:|---:|
| success | CONFIRMED | CONFIRMED | 1 | 1 |
| lost-ack-restart | RESERVED | CONFIRMED | 1 | 1 |
| duplicate-request | CONFIRMED | CONFIRMED | 1 | 1 |
| revoked-after-ack | REJECTED | REJECTED | 0 | 0 |
| amount-changed | REJECTED | REJECTED | 0 | 0 |
| recipient-changed | REJECTED | REJECTED | 0 | 0 |
| insufficient-balance | REJECTED | REJECTED | 0 | 0 |
| mined-revert | UNKNOWN | REJECTED | 0 | 0 |
| before-broadcast-restart | UNKNOWN | CONFIRMED | 1 | 1 |
| lost-broadcast-response | UNKNOWN | CONFIRMED | 1 | 1 |

错绑 0，重复付款 0，未授权付款 0，未决请求 0，故障恢复 3/3。

同目录 JSON 提供付款 ID、消息 ID、授权版本、交易哈希、状态轨迹和实测余额变化。
