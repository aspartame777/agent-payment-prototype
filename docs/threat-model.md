# AgentPay v1 Threat Model

The deployed proof-required profile, public inputs, retry rules and current trust assumptions are specified in [the ZK profile](../docs/zk-proof-format-v1.md). The sections below describe the original v1 baseline.


本文档描述当前本地原型的攻击者、信任边界、防护和剩余风险。它不构成生产安全或法律合规声明。

## 系统角色

```text
Principal
Agent
Merchant
VASP A
VASP B
本地 API
DelegationRegistry
AgentPayPayment
VaspRegistry
```

## 信任边界

当前原型把本地 API 视为可信组件。API 负责：

- 生成 Principal mandate 并调用注册。
- 生成 Merchant intent 和 VASP attestation。
- 调用合约结算。
- 管理本地状态文件。

合约是付款和授权的最终执行点，但仍依赖 API 传入正确的 mandate hash、intent 和签名。

## 攻击者与防护

### 1. 被攻破的 Agent

Agent 只能调用已注册的 mandate 并提交与 mandate 一致的 recipient、amount 和 nonce。

防护：

- Principal 签名 mandate。
- 合约检查 agent 地址。
- 合约检查单笔和每日额度。
- 合约检查白名单。
- 合约检查 nonce。

剩余风险：

- Agent 可以尝试高频小额付款，直到每日额度耗尽。
- Agent 可以在授权有效期内持续付款。

### 2. 被攻破的本地 API

API 持有测试 mnemonic，可以生成签名并提交结算。

防护：

- 合约仍然验证 Principal、Merchant 和 VASP 签名。
- API 不能绕开合约中的限额、白名单和 nonce。

剩余风险：

- API 如果完全控制测试钱包，可以伪装成所有测试角色。
- 当前自动 approve 让 Principal 的测试 allowance 直接指向结算合约。
- 因此本地 API 仍是原型的主要信任假设。

### 3. 被攻破的 Merchant key

Merchant key 可以签发虚假 PaymentIntent。

防护：

- 合约验证 Merchant 签名。
- 资源服务还要核对 resourceHash 和 paymentId。

剩余风险：

- 单一 Merchant key 被攻破后可以签发任意 invoice。
- 真实系统需要 key 轮换和撤销。

### 4. 被攻破的 VASP key

VASP key 可以签发虚假 attestation。

防护：

- `VaspRegistry` 只接受已注册 key。
- 合约要求两个 VASP attestation。
- VASP 可被撤销。

剩余风险：

- 两个 VASP key 都被攻破时，合规证据不可信。
- 当前 VASP A/B 在同一进程中模拟，尚未验证真实独立密钥管理。

### 5. 重放攻击

攻击者重放旧 envelope 或旧 settlement。

防护：

- messageId replay set。
- ACK 按 messageId 保存。
- mandate nonce 和 payment nonce 防止重复。
- invoiceId 和 paymentId 只能结算一次。

剩余风险：

- 不同链 ID 之间的重放尚未测试。
- 独立服务间的跨进程重放尚未测试。

### 6. 证据篡改

攻击者修改密文、签名、ACK 或链下证据。

防护：

- AES-GCM 认证密文。
- Ed25519 消息签名。
- EIP-712 VASP attestation。
- 合约核对 Travel Rule payload hash。

剩余风险：

- 合约只能核对 hash，不能解读或验证完整身份字段。
- canonicalization 未来变更会改变 hash。

### 7. 隐私风险

身份字段不能直接上链。

当前状态：

- 链上只记录 Travel Rule payload hash。
- 身份字段位于链下加密 payload。
- commitment 尚未接入 ZK。

剩余风险：

- 当前 `ivmsPayload` 会出现在本地 402 response 和测试状态中。
- 未来 ZK 阶段应只返回 commitment 和 proof，不返回完整 payload 给无关方。
- commitment 本身可能被关联分析，需要 salt 和轮换。

## 数据治理

### 保存内容

本地状态文件包含：

- VASP 私钥。
- 模拟身份字段。
- mandate。
- ACK。
- audit 事件。

### 建议规则

- 状态文件权限保持 `0600`。
- 合成数据可随时重建。
- 不写入真实身份、真实资金或生产密钥。
- 每次演示结束可以删除 `data/` 下的状态文件。
- 若扩展到多实例，需要数据库事务和跨进程锁。

## 证明语义

必须明确区分：

```text
签名证明：某个密钥持有者曾经对某份数据作出声明。
合约证明：协议约束在给定输入下被执行。
未来 ZK 证明：在给定 commitment 和 root 下，private 数据满足某个 predicate。
```

这些都不等于：

- 身份在现实中真实。
- KYC 或制裁筛查完整。
- 交易符合法律。
- 系统不可攻破。

## 尚未覆盖

- 真实网络中间人。
- 真实 VASP 身份和 LEI。
- 跨链重放。
- 链重组。
- 多 API 实例并发。
- 密钥轮换和硬件保护。
- 生产级 ZK 电路。
