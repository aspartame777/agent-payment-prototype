# AgentPay Compliance Profile v1

The deployed proof-required profile, public inputs, retry rules and current trust assumptions are specified in [the ZK profile](../docs/zk-proof-format-v1.md). The sections below describe the original v1 baseline.


本文档是开放标准草案，供第三方合规工具和 verifier 使用。它把 AgentPay 的 mandate、402 PaymentIntent、Travel Rule evidence 和 receipt 组合成可独立验证的公开格式。

## 目标

第三方不依赖本地 API，也能验证：

- Principal mandate 签名。
- Merchant PaymentIntent 签名。
- VASP A/B attestation。
- Travel Rule payload hash。
- paymentId、invoiceId 和 transactionReference 绑定。
- 链上 `PaymentSettled` 事件。

## 文档对象

```text
DelegationMandate
PaymentIntent
VaspAttestation
TravelRuleEvidence
PaymentReceipt
SettlementInput
Ivms101Payload
```

每个对象都有 JSON Schema，位于 `schemas/`。

## 规范版本

```text
profile = "agentpay-v1"
schemaVersion = 1
```

## 对象关系

```text
DelegationMandate
    -> mandateHash

PaymentIntent
    -> paymentIntentHash
    -> travelRulePayloadHash

Ivms101Payload
    -> canonical JSON
    -> sha256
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

使用以下规则：

1. 对象 key 按 UTF-8 字典序排序。
2. 数组顺序保持不变。
3. 数字使用十进制字符串。
4. 字符串使用 NFC 归一化。
5. 禁止重复 key、NaN 和 undefined。

规范实现位于 `src/ivms101/canonicalize.js`。

## 字段映射

### DelegationMandate 与 AP2/x402

| AgentPay 字段 | 外部概念 |
|---|---|
| principal | AP2 principal |
| agent | delegated agent |
| perTransactionLimit | AP2 spending limit |
| dailyLimit | AP2 daily limit |
| recipientAllowlist | allowed beneficiaries |
| validFrom / validUntil | mandate window |
| nonce | AP2 mandate version |
| paymentRailHash | `agentpay-402-v1` |

### PaymentIntent 与 x402

| AgentPay 字段 | x402 概念 |
|---|---|
| invoiceId | payment request id |
| merchant | merchant identity |
| payee | recipient address |
| amount | x402 amount |
| resourceHash | protected resource |
| travelRulePayloadHash | Travel Rule evidence |
| travelRuleProfileHash | IVMS101 profile |

### Ivms101Payload 与 IVMS101

| AgentPay 字段 | IVMS101 概念 |
|---|---|
| originator | originator person/account |
| beneficiary | beneficiary person/account |
| originatingVasp | originating VASP |
| beneficiaryVasp | beneficiary VASP |
| transaction.transactionReference | transaction reference |
| transaction.asset | asset |
| transaction.amount | amount |
| agent.agentId | supplementary agent identity |
| agent.taskId | supplementary task id |
| agent.mandateVersion | supplementary mandate version |

## 公开证据格式

链上公开证据应只包含：

```text
travelRulePayloadHash
transactionReference
paymentIntentHash
mandateHash
vasp A/B attestation hashes
complianceProofHash
```

身份明文只出现在 VASP 之间的加密 exchange 中。

## 第三方 verifier

参考实现：

```text
verifier/agentpay-verify.js
```

它验证 mandate、Merchant、VASP、Travel Rule hash 和 paymentId 绑定，不要求连接本地 API。

## 扩展规则

新增字段必须向后兼容：

- 提升 `schemaVersion`。
- 更新 Schema。
- 增加测试向量。
- 保持旧 verifier 能忽略未知可选字段，但不能忽略新增 mandatory 字段。
