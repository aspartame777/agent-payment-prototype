# AgentPay 项目交接说明

## 一句话结论

当前项目已完成 Track 6 + Track 7 的本地端到端原型：代理在额度和授权约束下发起 pUSD 支付，两个模拟 VASP 交换受保护的 Travel Rule 消息，链上记录支付及证据哈希，API 维护支付状态并处理重试和部分中断恢复。

它适合作为 interim prototype，但还不是完整的 testnet 互操作实现，也不是无需信任 API 的生产级合规系统。

## 当前已完成

### Track 6：Travel Rule data

- 模拟 VASP A/B 交换合成 Travel Rule 消息。
- 使用 Ed25519 签名。
- 使用 X25519、HKDF-SHA256 和 AES-256-GCM 加密。
- 接收方解密、验签、检查规范化载荷并返回签名 acknowledgement。
- 相同消息重送时返回原签名确认；相同 `messageId` 携带冲突内容时拒绝。
- 将 Travel Rule 消息哈希绑定到链上支付记录。
- 链上只保存哈希、地址和金额，不保存身份消息正文。
- 已测试密文、签名和确认消息篡改，以及冲突消息拒绝。

### Track 7：Agent payments

- 配置代理代表 principal 执行稳定币支付。
- 支持单笔限额和每日累计限额。
- 支持收款人白名单。
- 支持授权过期和撤销。
- 合约只允许配置的 agent 执行登记支付。
- 链上记录 principal、agent、recipient、token、amount、Travel Rule hash 和 authorization hash。
- 支持 HTTP 幂等键、相同请求重试和同键不同请求拒绝。
- 在同一部署和本地状态文件可用时，支持中断后查询、重送已签名交易和核对链上结果；不确定状态不会直接创建新付款。
- 控制台可以查看账户余额、区块、交易、支付事件和审计阶段。

## 当前验证结果

- 合约、策略、授权、白名单、Travel Rule、重放保护和重入场景已有自动化测试。
- smoke test 和故障实验已验证：
  - 正常支付到达 `CONFIRMED`；
  - 超过单笔限额的支付在上链前被拒绝；
  - 撤销授权后支付被拒绝；
  - 相同幂等键不会产生第二笔结算；
  - 同一幂等键提交不同内容会被拒绝；
  - 消息哈希、签名消息与链上记录一致；
  - 确认丢失、撤销时机、广播前后中断等 10 个本地故障场景中，没有观察到错绑、重复付款或未授权付款。
- `npm run evaluate` 可测量本地链上的策略延迟、Travel Rule 消息大小、Gas 和完整支付延迟。
- 当前 Gas 和延迟数据只是本机 Hardhat 固定条件下的观测值，不能外推到公链或真实 VASP；尚未模拟真实网络中的 Gas 波动和复杂交易时序。

## 完成度判断

### Track 6

- 核心密码学、确认、重放保护和链上哈希绑定：基本完成。
- 选题要求的完整互操作交付：部分完成。
主要原因：VASP 目前在同一个 Node.js 进程中模拟，运行在本地 Hardhat 链，尚未使用完整 IVMS101 字段，也没有真实网络服务之间的互操作。

### Track 7

- 受限代理支付、额度、撤销和审计：基本完成。
- 选题要求的完整 402-paid API：部分完成。
主要原因：当前是 `POST /payments`，尚未实现 HTTP 402 payment negotiation，也没有接入 x402、MPP、AP2 或 ACP。授权由 API 创建，尚未使用 principal 钱包签名的 delegation mandate；撤销主要由 API 状态控制，合约不会独立验证额度和撤销状态。

## 重要信任边界和限制

- API 负责授权、额度、白名单和 Travel Rule 验证，属于可信组件。
- `PaymentRegistry` 目前只记录传入的哈希，不独立验证 VASP 签名或 Travel Rule 正文。
- principal 使用 Hardhat 解锁测试账户，未验证真实用户钱包签名和生产密钥管理。
- VASP 密钥首次生成后保存在本地状态文件中，当前不是生产密钥管理方案。
- 状态保存在本地 JSON 文件，面向单进程演示，不支持多 API 实例并发写入。
- 使用合成身份、测试代币和本地链，不代表法律合规、真实 VASP 互操作或生产安全性。

## 下一步优先级

1. 增加 HTTP 402 流程：服务请求返回付款要求，agent 完成支付后再返回服务结果。
2. 增加 principal 签名的 EIP-712 delegation mandate，绑定 agent、金额、收款人、有效期和 nonce。
3. 将 VASP A/B 拆成独立服务，通过 HTTP 或消息队列交换消息。
4. 使用更接近 IVMS101 的字段结构，并明确字段映射和数据保留策略。
5. 增加独立服务间的网络超时、重复 acknowledgement 和跨服务故障测试；扩展到多实例协调和链重组场景。
6. 增加复杂时序下的 Gas fee 实验：模拟 EIP-1559 base fee、priority fee 波动，交易拥堵和并发 nonce 竞争，确认延迟，广播后重试或 replacement transaction，以及 API 在这些阶段中断的情况。
7. 为 Gas 实验记录总成本、Gas 使用量、确认延迟、失败/替换交易数量和恢复次数，并验证重试仍然至多一次结算、消息哈希不变、额度不会重复扣除。
8. 评估把部分授权约束或签名验证移入链上，减少 API 单点信任。
9. 如课程最终要求需要，再部署到公共测试网并补充真实 RPC、密钥和部署说明。

## Interim 汇报定位

当前内容足以支持 interim report。建议将项目定位为：

> A local end-to-end engineering prototype that links delegated authorization, off-chain Travel Rule acknowledgement, and on-chain settlement, with tests for retries and interrupted payments.

不要声称已经完成完整 x402、真实 VASP interoperability、无需信任 API 的合规系统或生产级 Travel Rule compliance。
