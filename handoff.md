# AgentPay 项目交接说明 v2

最后更新：2026-12-01

本文件是当前项目的唯一交接文档。它完整记录项目现状、文件用途、已完成内容、剩余工作、验收标准和限制。旧版交接说明已经作废。

## 一、当前状态

AgentPay 已经完成协议 v1 接口冻结和以下功能：

- Principal 签署的 EIP-712 delegation mandate。
- Merchant 签署的 PaymentIntent。
- VASP A/B 的 EIP-712 attestation。
- 合约强制授权、限额、白名单和撤销。
- 402 resource challenge。
- 链上 settlement 和 resource unlock。
- IVMS101 风格数据模型。
- 深度 canonicalization。
- JSON Schema。
- 开放标准文档。
- 第三方 verifier。
- VASP transport HTTP handler。
- threat model 和数据治理文档。

当前自动化测试为 **20 个，全部通过**。真实 HTTP 402 流程已经验证。

## 二、运行目录

以下命令都在项目根目录执行。不同电脑上的具体路径可能不同，因此本文件不写绝对路径。

## 三、常用命令

```bash
cd <项目根目录>

npm install
npm run compile
npm test
npm run deploy:v1
./start-demo.sh
```

网页地址：

```text
http://127.0.0.1:3000/
```

说明：

- 当前目录不包含 `node_modules`，首次运行需要安装依赖。
- `start-demo.sh` 使用 `scripts/deploy-v1.js`，会同时部署旧 `PaymentRegistry` 和 v1 合约，以保证旧测试路径和 v1 路径都能运行。

## 四、冻结协议摘要

完整协议见 `docs/protocol-v1.md`。

### 核心对象

```text
DelegationMandate
PaymentIntent
VaspAttestation
SignedVaspAttestation
SettlementInput
Ivms101Payload
```

### EIP-712 domain

```text
name = "AgentPay"
version = "1"
chainId = 当前链 ID
verifyingContract = 对象对应的验证合约
```

三个 EIP-712 primary type 的验证合约：

- `DelegationMandate`：`DelegationRegistry`
- `PaymentIntent`：`AgentPayPayment`
- `VaspAttestation`：`VaspRegistry`

### 关键 hash

```text
mandateHash = EIP712.hashStruct(DelegationMandate)
paymentIntentHash = EIP712.hashStruct(PaymentIntent)
travelRulePayloadHash = sha256(canonicalJson(ivms101Payload))
messageIdHash = keccak256(abi.encodePacked(utf8MessageId))
```

### paymentId

```text
paymentId = keccak256(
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
)
```

`travelRulePayloadHash` 不参与 `paymentId`，因为它需要在 Travel Rule payload 中引用 `paymentId`。

## 五、文件清单

### 5.1 新增 Solidity

#### contracts/libraries/AgentPayTypes.sol

冻结的 Solidity 数据类型：

- `DelegationMandate`
- `PaymentIntent`
- `VaspAttestation`
- `SignedVaspAttestation`
- `SettlementInput`

#### contracts/libraries/AgentPayEIP712.sol

不依赖 OpenZeppelin 的 EIP-712 工具：

- domain separator
- struct hash
- 签名恢复和验证

#### contracts/interfaces/IDelegationRegistry.sol

冻结的 mandate registry 接口。

#### contracts/interfaces/IAgentPayPayment.sol

冻结的结算合约接口。

#### contracts/interfaces/IVaspRegistry.sol

冻结的 VASP registry 接口。

#### contracts/DelegationRegistry.sol

mandate registry 实现：

- 验证 Principal 签名。
- 保存 mandate。
- 验证白名单。
- 验证单笔和每日限额。
- 验证有效期和撤销。
- 防止 nonce 重放。
- 只允许支付合约消费额度。

每日额度按香港时间计算：

```text
day = (block.timestamp + 8 hours) / 1 days
```

#### contracts/VaspRegistry.sol

VASP registry 实现：

- 注册 VASP 签名账户。
- 撤销 VASP。
- 发布 synthetic customer root。
- 验证 VASP attestation。

#### contracts/AgentPayPayment.sol

结算合约实现：

- 验证 Merchant 签名。
- 验证 mandate。
- 验证两个 VASP attestation。
- 验证 Travel Rule payload hash。
- 保存 compliance proof hash。
- 执行 token transfer。
- 发出 `PaymentSettled`。
- 防止 invoice 和 payment id 重复结算。

### 5.2 新增 JavaScript

#### src/protocol-v1.js

JavaScript 版的协议类型、hash 和签名工具。

#### src/payments-v1.js

v1 支付编排：

- 派生测试钱包。
- 创建和注册 mandate。
- 构造 IVMS101 payload。
- 生成 Merchant 签名。
- 生成 VASP A/B attestation。
- 生成 settlement package。
- 自动 approve token。
- 提交结算和读取 receipt。

#### src/ivms101/canonicalize.js

深度 canonicalization。

#### src/ivms101/model.js

构造 IVMS101 风格 payload。

#### src/ivms101/validate.js

验证 mandatory 字段。

#### src/ivms101/index.js

IVMS101 模块的公共出口。

#### src/vasp-service.js

VASP transport 的 HTTP handler。

#### services/vasp-gateway.js

启动 VASP transport 服务。

#### verifier/agentpay-verify.js

独立 verifier。

### 5.3 新增部署脚本

#### scripts/deploy-v1.js

部署：

- `TestToken`
- 旧 `PaymentRegistry`
- `DelegationRegistry`
- `VaspRegistry`
- `AgentPayPayment`

并写入 `deployments.json`。

### 5.4 新增 Schema

#### schemas/delegation-mandate.json

`DelegationMandate` 的 JSON Schema。

#### schemas/payment-intent.json

`PaymentIntent` 的 JSON Schema。

#### schemas/vasp-attestation.json

`VaspAttestation` 的 JSON Schema。

#### schemas/settlement-input.json

`SettlementInput` 的 JSON Schema。

#### schemas/travel-rule-evidence.json

Travel Rule 证据包的 JSON Schema。

#### schemas/payment-receipt.json

付款 receipt 的 JSON Schema。

#### schemas/ivms101-payload.json

IVMS101 payload 的 JSON Schema。

### 5.5 新增文档

#### docs/protocol-v1.md

冻结协议规范。

#### docs/threat-model.md

攻击者、防护、剩余风险、数据治理和证明语义。

#### docs/two-person-handoff.md

两人分工边界。

#### spec/agentpay-standard-v1.md

AgentPay Compliance Profile v1 开放标准草案。

### 5.6 新增测试

#### test/v1-contracts.test.js

v1 合约层测试。

#### test/v1-payments.test.js

v1 payments 模块和 verifier 测试。

#### test/v1-server.test.js

v1 402 HTTP 接口测试。

#### test/vasp-service.test.js

VASP transport 测试。

## 六、修改过的现有文件

### src/travel-rule.js

- 使用 IVMS101 的深度 canonicalization。
- 暴露 `getReceipt`。
- 保持原有 Ed25519、X25519、AES-256-GCM 和防重放逻辑。

### src/payments-v1.js

- 从扁平字段改为 IVMS101 payload。
- 增加自动 token approve。
- 返回 `mandate`、`principalSignature` 和 `ivmsPayload`，供 verifier 使用。

### src/server.js

- 新增 `/api/v1/resource`。
- 新增 `/api/v1/settle`。
- JSON 响应支持 BigInt。
- 保留旧的 `/payments` 和 `/authorizations/*`。

### start-demo.sh

- 部署脚本改为 `scripts/deploy-v1.js`。

### package.json

- 新增 `deploy:v1` script。

### README.md

- 新增 v1 API 和文件说明。

## 七、已完成工作

### 协议层

- 冻结类型和 hash 规则。
- 定义错误码。
- 定义状态机。

### 合约层

- `DelegationRegistry`
- `VaspRegistry`
- `AgentPayPayment`

### 服务层

- v1 支付编排。
- 402 resource challenge。
- settle 和 receipt。
- VASP transport。
- IVMS101 和 canonicalization。

### 标准和工具

- JSON Schema。
- 开放标准文档。
- 独立 verifier。
- threat model。

### 验证

- 20 个自动化测试。
- 真实 HTTP 402 流程。
- 本地 Hardhat 部署。

## 八、剩余工作

以下工作当前未完成。

### 1. ZK 合规证明

当前 `AgentPayPayment` 只保存 `complianceProofHash`，还没有 verifier 验证 proof。

需要完成：

- customer commitment 格式。
- customer Merkle tree。
- VASP root 发布和 epoch。
- Circom circuit。
- Groth16 proof。
- Solidity verifier。
- nullifier。
- `AgentPayPayment` 调用 verifier。

### 2. v1 多轮评测

当前评测脚本仍以旧路径为主。需要：

- 测量 mandate 签名和验证。
- 测量 402 challenge 到 settle 的延迟。
- 测量 Travel Rule 消息大小。
- 测量 proof 生成和验证。
- 测量 Gas 和延迟分布。
- 至少 30 个样本，重复 3 轮。
- 增加真实进程中断测试。

### 3. 前端失败场景

网页当前只有成功支付主流程。还需要：

- 撤销授权按钮。
- 非白名单拒绝演示。
- 篡改消息和重放演示。
- 402 resource 入口。
- `REVIEW` 状态处理。

### 4. 最终技术报告

如果课程要求最终报告，再补充完整报告。

## 九、剩余工作的验收标准

### ZK

- 至少一个 Groth16 proof 在 Hardhat verifier 上验证成功。
- 错误 path 失败。
- 错误 amount 失败。
- nullifier 重放失败。
- proof 不暴露姓名和身份证件。

### 评测

- 原始数据可复现。
- 每次运行保存结果。
- 不把本机结果外推到公链。

### 前端

- 页面可以直接展示主要失败路径。
- 撤销授权无需额外终端命令。
- 402 资源访问可以在页面上完成。

## 十、已知限制

- VASP A/B 仍共用同一个 `createVaspPair` 实例，通过 HTTP transport 暴露。真实私钥完全分离和多进程并发尚未完成。
- `complianceProof` 只保存 hash，尚未验证。
- 网页成功支付路径可用，失败路径仍主要靠测试脚本。
- 本地状态文件包含模拟 VASP 私钥，仅用于原型。
- API 使用本地测试钱包自动 approve token。
- 身份明文只出现在链下加密消息和本地测试状态中，尚未接入 ZK commitment。

## 十一、变更规则

以下内容不得单方面修改：

- `AgentPayTypes` 字段。
- EIP-712 type name。
- `paymentId` 派生公式。
- canonicalization 规则。
- 合约接口函数和 error 名。
- 402 request 和 receipt 绑定。

任何修改都必须：

1. 提升 `schemaVersion`。
2. 提升 EIP-712 `version`。
3. 更新 `docs/protocol-v1.md`。
4. 更新 Schema。
5. 更新双方代码。
6. 更新测试向量。

## 十二、下一步入口

接手 ZK 和评测的成员应先阅读：

```text
docs/protocol-v1.md
docs/threat-model.md
spec/agentpay-standard-v1.md
schemas/*
src/ivms101/*
verifier/agentpay-verify.js
contracts/AgentPayPayment.sol
contracts/VaspRegistry.sol
```

ZK 开始前需要先冻结 commitment、root、nullifier 和 verifier 接口。
