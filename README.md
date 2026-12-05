# AgentPay 本地区块链支付原型

AgentPay 是一个用于课程项目和概念验证的本地支付原型。它把支付策略检查、模拟的 VASP Travel Rule 信息交换、代付授权、ERC-20 测试代币转账和链上审计记录串在同一个演示流程中，并提供网页控制台查看和操作本地链。

> 本项目仅用于本地演示和测试。pUSD 是没有实际价值的测试代币；项目不连接真实银行、VASP 或公链，也不适用于真实资金或生产环境。

## 当前交付版本

默认演示使用强制 Groth16 验证的 402 支付合约。安装依赖后运行以下命令。

```sh
pnpm install --frozen-lockfile
./start-demo.sh
```

启动脚本会用本地 Hardhat 测试账户为每位测试委托人签署并登记演示授权。通过该脚本启动时，网页上的签署和撤销按钮也使用所选的本地测试账户。打开 http://127.0.0.1:3000 即可在「自定义测试支付」选择委托人和收款人，也可以获取报告报价、测试无效证明、结算、重试并读取报告。若需单独更新某位测试委托人的授权，可运行 `PRINCIPAL_INDEX=4 npm run authorize:v1`，将编号换成所需账户。 每位委托人同时只有一份有效授权。新授权会替换旧授权，当天已用额度按委托人和代币累计，以香港时间划分每日额度。

[证明格式、IVMS101 范围与第三方核验](docs/zk-proof-format-v1.md) · [三轮评测](reports/zk-evaluation.md)

以下章节记录初版控制台与基线实验。当前证明版的演示和验收命令见上方。

## 目录

- [功能概览](#功能概览)
- [系统架构](#系统架构)
- [运行要求与安装](#运行要求与安装)
- [启动和停止](#启动和停止)
- [控制台介绍](#控制台介绍)
- [进行一笔支付](#进行一笔支付)
- [查看链上结构和值](#查看链上结构和值)
- [授权操作](#授权操作)
- [自动化验证](#自动化验证)
- [技术报告](reports/technical-report.md)
- [HTTP API](#http-api)
- [项目文件](#项目文件)
- [常见问题](#常见问题)
- [原型范围和限制](#原型范围和限制)

## 功能概览

- **支付策略检查**：按委托人分别检查授权、单笔限额、每日累计限额和收款地址白名单。当前每个委托人的默认单笔上限为 25 pUSD、每日累计上限为 100 pUSD。
- **模拟 VASP 信息交换**：生成合成的 Travel Rule 消息，由发送方签名并加密，接收方认证解密、验签并返回签名确认；相同消息重送返回原签名确认，冲突或篡改数据会被拒绝。
- **代理代付**：在授权和策略通过后，由代理账户调用链上登记合约完成测试代币转账。
- **链上记录**：记录支付 ID、付款方、代理、收款方、代币、金额、Travel Rule 消息哈希和授权 ID 哈希，并产生 `PaymentRecorded` 事件。
- **控制台观察**：查看本地链高度、账户余额、支付事件、区块、交易收据、合约地址和支付审计阶段。
- **多账户测试**：集中查看部署账户、代理、多个委托人、白名单收款人和观察账户的 pUSD 余额；支付时可选择付款委托人和收款人。
- **自动化演示和测试**：用脚本验证成功支付、限额拦截、撤销授权、消息签名/加密、重放拦截和链上哈希关联。

## 系统架构

```text
浏览器控制台
      │ HTTP
      ▼
本地 Node.js API ── 策略检查 / 授权状态 / 审计日志
      │              Travel Rule VASP A ↔ VASP B 模拟
      │ JSON-RPC
      ▼
Hardhat 本地 EVM（chain ID 31337）
      ├── TestToken：6 位小数的 pUSD 测试代币
      └── PaymentRegistry：代理权限检查、代币转账、支付事件与哈希记录
```

网页和 API 只在本机回环地址提供服务。API 通过 Hardhat 提供的测试账户连接本地 EVM。启动时脚本会启动本地链、部署合约，再启动 API 服务。

一笔成功支付的处理顺序如下：

1. 浏览器提交金额，API 验证金额格式。
2. 策略模块检查授权、单笔限额、累计限额和收款白名单。
3. 模拟的 VASP 双方交换 Travel Rule 消息：发送方签名和加密；接收方认证解密、验证签名与规范化载荷、检查消息是否已处理，并返回带接收方签名的确认。
4. 付款账户在必要时向结算合约授予测试代币额度。
5. API 复核当前授权版本和到期时间，持久化已签名交易与预期交易哈希。代理调用 `PaymentRegistry`，合约检查代理权限和参数后，将 pUSD 转给收款方并记录支付信息。
6. API 核对交易收据、签名消息及链上付款各字段，审计状态更新为 `CONFIRMED`。

策略和 VASP 模拟发生在链下；链上合约负责受限代理执行、代币转账和支付记录。API 是执行链下授权和策略判定的可信组件；若 API 或其本地状态文件被控制，合约当前不会独立重新验证限额、白名单、授权撤销或 Travel Rule 签名。委托人测试账户通过本地节点的解锁账户批准代币额度，故原型也不验证真实用户的钱包签名或密钥管理。不要把链下检查误认为由智能合约独立执行。

## 运行要求与安装

适用于 Intel 和 Apple 芯片的 macOS。需要安装受 Hardhat 支持的 Node.js LTS 版本（建议 Node.js 20 或 22）及其附带的 npm。安装完成后，在终端确认 `node` 和 `npm` 命令可用。

在项目目录执行：

```bash
npm install
npm run compile
```

`npm install` 安装项目依赖；`npm run compile` 编译智能合约。项目使用 `package.json` 管理依赖，不需要全局安装 Hardhat。

## 启动和停止

在项目目录启动完整演示环境：

```bash
./start-demo.sh
```

脚本会依次启动 Hardhat 本地链、部署测试代币和登记合约，再启动支付 API。看到服务已就绪的提示后，在浏览器打开：

```text
http://127.0.0.1:3000/
```

启动脚本所在终端需要保持运行。按 `Control-C` 会停止本次启动的 API 和本地链。首次运行前请先执行安装步骤；如果脚本报告依赖缺失，在项目目录运行 `npm install` 后重试。

如果提示 API 或 8545 端口已被占用，说明相应本地服务已运行或端口被其他程序使用。关闭已有演示进程后再启动，避免 API 连接到不匹配的链状态。浏览器打开现有的 `http://127.0.0.1:3000/` 即可使用已运行的控制台。

## 控制台介绍

### 顶部和网络状态

- **网络标识**：显示当前连接的本地网络和 chain ID（31337）。
- **刷新按钮**：重新读取区块、支付事件和余额等链上数据。
- **状态提示**：显示控制台是否成功连接 API 和本地链。

### 概览指标

- **当前区块**：本地链最新区块高度。部署合约和提交交易都会增加高度。
- **支付记录数**：当前 API 查询范围内发现的 `PaymentRecorded` 事件数。列表有返回条数限制，不等同于不受限的全链统计。
- **交易账户总余额**：以 pUSD 展示所有测试账户的余额总和，每个账户只计算一次。委托人和收款人是账户角色，不会重复计入总额。
- **策略和授权信息**：付款表单所选委托人拥有独立授权；其撤销或重置状态不影响其他委托人。每个委托人分别计算每日额度。

### 支付操作区

输入金额并提交后，控制台会显示成功结果或拒绝原因。收款方是演示环境中预设的白名单账户，不在控制台中切换。成功记录通常包括支付 ID、交易哈希、Travel Rule 哈希和确认状态。失败支付会返回对应的策略错误，例如 `TX_LIMIT_EXCEEDED` 或 `AUTH_REVOKED`。

### 支付和审计列表

每条支付记录包含金额、付款方/收款方、区块高度、交易哈希及 Travel Rule 哈希等信息。点击支付 ID 可以查看该笔支付的详细链上字段和 API 审计阶段，例如：

```text
POLICY_PASSED → TRAVEL_RULE_VERIFIED → CONFIRMED
```

列表显示的是链上事件和 API 为该支付保留的审计结果。授权、每日额度、付款请求、审计事件及已处理的 Travel Rule 消息 ID 保存在 `data/prototype-<deploymentId>.json`，API 重启后会继续使用。该文件仅用于单机原型，勿手工编辑。

### 区块、交易和合约信息

- 点击区块高度可以查看区块号、区块哈希、父区块哈希、时间戳、Gas 使用量及区块中的交易。
- 点击交易哈希可以查看发送方、接收方、nonce、交易状态、区块号、Gas 使用量和日志。
- 合约地址和账户地址可从控制台复制。当前地址只属于这次本地链部署；重新启动并重新部署后可能变化。

### 测试账户与余额

账户表会列出当前演示部署中的全部测试账户、角色、地址和 pUSD 余额。除部署账户和专用代理账户外，其余 8 个账户同时具有委托人和收款人身份，可在两类下拉框中选择。账户使用随机风格的英文姓名显示。每次支付后刷新页面，可以比较对应账户的余额变化。

重新部署时，部署脚本会给 8 个交易账户各发放 100 pUSD。如果是在旧部署上升级代码，可在项目目录执行 `./node_modules/.bin/hardhat run scripts/fund-additional-principals.js --network localhost`，为所有交易账户补足至 100 pUSD；重复运行不会超过目标余额。

## 进行一笔支付

1. 按照[启动和停止](#启动和停止)启动服务并打开控制台。
2. 在支付操作区输入正数金额，例如 `2`，提交支付。
3. 等待 API 执行策略检查、VASP 模拟交换和链上交易。
4. 成功时确认状态为 `CONFIRMED`，并检查交易哈希、Travel Rule 哈希和付款/收款余额。
5. 在支付列表点击该支付 ID 查看审计流程；点击交易哈希或区块高度查看链上数据。

可以尝试输入 `30` 来触发 25 pUSD 的单笔限额。策略拒绝发生在链上提交之前，不会产生对应的支付登记交易。

## 查看链上结构和值

推荐按以下顺序观察：

1. 先记录顶部当前区块高度以及付款/收款账户余额。
2. 提交一笔 `2` pUSD 支付。
3. 刷新控制台，查看区块高度增加、余额发生变化，以及支付事件列表出现新记录。
4. 打开支付详情，记录 `paymentId`、`travelRuleHash`、`authorizationIdHash` 和交易哈希。
5. 从支付详情进入对应交易和区块，查看交易收据状态及 `PaymentRecorded` 日志。
6. 核对支付详情中的 Travel Rule 哈希与合约事件中的值一致。

这可以直观展示“链下合规消息的哈希指纹被写入链上”的关联。合成消息正文和密钥不会作为明文写入区块链。

## 授权操作

当前 API 提供按委托人撤销和重置演示授权的接口。撤销后该委托人的支付应返回 `AUTH_REVOKED`；重置后可继续演示成功支付。省略 `principalIndex` 时默认操作账户 1。授权状态会保存到本地状态文件，不会删除已经写入本地链的支付记录。

```bash
curl -X POST http://127.0.0.1:3000/authorizations/revoke \
  -H 'content-type: application/json' -d '{"principalIndex":1}'
curl -X POST http://127.0.0.1:3000/authorizations/reset \
  -H 'content-type: application/json' -d '{"principalIndex":1}'
```

每日累计金额和已处理消息等状态会持久化到 `data/prototype-<deploymentId>.json`。`smoke-test.sh` 会重置账户 1 的授权；各委托人授权互不影响。

## 自动化验证

### 合约和模块测试

```bash
npm test
```

目前测试覆盖：

- 单笔限额、每日累计限额、收款白名单、撤销授权和过期授权。
- 失败支付释放每日额度预留，避免后续重试被错误占额。
- Travel Rule 消息签名验证、加密解密和重复投递确认复用。
- 只有配置的代理可以执行登记；成功时发生代币转账并记录消息哈希。
- 重复支付 ID 被拒绝；代币授权不足时状态、余额和事件回滚。
- 恶意测试代币尝试回调登记合约时，未授权调用被拦截，支付只记录一次。
- 支付请求需要幂等键；相同请求重复提交返回既有状态，不会再次转账；同一键用于不同请求会返回 `409`。

当前测试尚未覆盖不同网络间的签名重放，以及多节点共识；评估脚本的性能数据是单机本地链测量，不代表公链或生产环境。

### 可重复评估

```bash
npm run evaluate
```

脚本会在临时 Hardhat 链上测量策略判定、撤销拒绝延迟、Travel Rule 加密/签名/解密/确认、消息大小、相同授权规则下的代理直接转账和完整代理支付、故障恢复与绑定正确性的延迟与 Gas，并生成 `reports/evaluation-latest.md` 和 `.json`。可用 `EVAL_SAMPLES=30 npm run evaluate` 调整样本数。结果是本机原型的观察值，不代表公链或真实 VASP 的性能结论。

编译合约可执行：

```bash
npm run compile
```

### 端到端场景演示

先保持 `./start-demo.sh` 运行，在另一个终端进入项目目录并执行：

```bash
./scripts/smoke-test.sh
```

脚本会验证：

- 创建/重置一个新的测试授权。
- 正常支付成功，审计状态到达 `CONFIRMED`。
- 超出单笔上限的支付被拒绝，原因为 `TX_LIMIT_EXCEEDED`。
- 撤销授权后支付被拒绝，原因为 `AUTH_REVOKED`。
- 模块演示中的金额超限和非白名单收款人拦截。
- VASP 消息加密、解密、签名和确认，代理完成代币转账，链上哈希匹配，重复投递取得同一份确认。

脚本成功结束后授权处于撤销状态。要从控制台继续支付，请执行[授权重置](#授权操作)。测试会向正在运行的本地链写入交易，因此区块和余额会随测试变化。

## HTTP API

基础地址：`http://127.0.0.1:3000`

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/health` | 检查 API 和部署地址 |
| `GET` | `/api/overview` | 网络、区块、账户余额、策略及授权概要 |
| `GET` | `/api/blocks?limit=10` | 查询最近区块（最多 30 个） |
| `GET` | `/api/blocks/{height}` | 查看指定区块和交易 |
| `GET` | `/api/transactions/{hash}` | 查看交易、收据及日志 |
| `GET` | `/api/payments?limit=30` | 查询最近支付事件（最多 100 条） |
| `POST` | `/payments` | 提交支付，例如 `{"amount":2}` |
| `GET` | `/payment-requests/{idempotencyKey}` | 查询付款请求状态并尝试恢复已提交交易 |
| `GET` | `/audit/{paymentId}` | 查询该笔支付的 API 审计事件及结果 |
| `POST` | `/authorizations/revoke` | 撤销指定委托人的授权，JSON 可传 `principalIndex`（默认 1） |
| `POST` | `/authorizations/reset` | 重置指定委托人的授权，JSON 可传 `principalIndex`（默认 1） |
| `GET` | `/api/v1/resource` | 返回 402 PaymentIntent、Merchant 签名、VASP attestation 和 settlement package |
| `POST` | `/api/v1/settle` | 将 v1 package 提交给 `AgentPayPayment` 合约结算 |
| `GET` | `/api/v1/resource?paymentId=...` | 已结算时返回资源，否则返回 402 状态 |

v1 合约流程由 `AgentPayPayment`、`DelegationRegistry` 和 `VaspRegistry` 提供。
`scripts/deploy-v1.js` 部署 v1 合约和兼容旧流程的 `PaymentRegistry`。

支付示例：

```bash
curl -X POST http://127.0.0.1:3000/payments \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: demo-payment-0001' \
  -d '{"amount":2}'
```

## 项目文件

```text
contracts/                 Solidity 测试代币和支付登记合约
contracts/interfaces/      AgentPay v1 冻结接口
contracts/libraries/       AgentPay v1 类型和 EIP-712 工具
src/server.js              本地 HTTP API、链交互和审计流程
src/payments-v1.js         402 支付、mandate 和 VASP attestation 编排
src/protocol-v1.js         v1 类型、hash 和签名辅助
src/policy.js              授权、限额与收款白名单规则
src/travel-rule.js         合成 VASP 消息加密、签名和重放检查
src/audit.js               运行时 API 审计日志
src/state-store.js         授权、额度、幂等请求和审计状态持久化
public/index.html          控制台页面结构
public/app.css             控制台样式
public/app.js              控制台交互和数据刷新
scripts/deploy.js          部署本地合约
scripts/deploy-v1.js       部署 AgentPay v1 合约
scripts/fund-additional-principals.js  为现有部署补足交易账户测试余额
scripts/demo.js            独立模块演示
scripts/evaluate.js        可重复的策略、消息与交易开销评估
scripts/smoke-test.sh      HTTP 与模块端到端验证
reports/                   最近一次评估结果和方法说明
reports/technical-report.md 项目范围、架构、信任边界和初步评估
test/                      Hardhat 自动化测试
start-demo.sh              启动本地链、部署和 API
deployments.json           当前本地部署地址
```

## 常见问题

**提示找不到 `node` 或 `npm`**：Node.js 安装后需要让终端能够在 `PATH` 中找到 `node` 和 `npm`。安装后关闭并重新打开终端，再执行 `node --version` 和 `npm --version` 检查。

**提示依赖缺失或找不到 Hardhat**：确认当前目录是项目根目录，然后执行 `npm install`。如果依赖安装报错，请检查 Node.js 版本是否为受支持的 LTS 版本。

**网页无法连接或启动脚本提示端口占用**：确认 `./start-demo.sh` 仍在运行。若端口 3000 或 8545 已被其他本地进程占用，先停止占用它的演示服务，再重新启动本项目。

**支付返回 `AUTH_REVOKED`**：演示授权已撤销。执行授权重置请求，或重新启动完整演示环境。

**找不到部署文件或合约地址**：`deployments.json` 需要与当前本地链部署相匹配。最直接的恢复方法是停止演示，再运行 `./start-demo.sh`，由脚本重新启动链并部署合约。

## 原型范围和限制

- 所有账户、VASP 和付款数据都是合成的；测试代币没有实际价值。
- 仅连接本地 Hardhat 网络（chain ID 31337），不可用于真实网络或真实资金。
- 演示密钥、账户和密码学流程只用于原型验证，不是生产密钥管理方案。
- 每位委托人的白名单目前由演示配置预设，控制台不支持账户管理或修改限额/白名单。
- API 状态保存在本地 `data/prototype-<deploymentId>.json`，属于单进程原型存储；不支持多个 API 实例并行写入，也没有数据库事务或跨进程文件锁。已经确认写入本地链的区块不会因为 API 重启而回滚。
- 提交前中断可用持久化消息恢复。提交决定作出后，原始签名交易和交易哈希已经保存；广播结果未知时保留额度，重启或用原幂等键重试会查询或重发同一交易。旧部署若缺少签名证据，仅保留历史记录供核查。
- VASP 交换使用合成数据和项目内协议模拟，不是完整的 IVMS101 或真实机构互操作实现。
- 合约检查代理身份和支付参数，但授权有效期、每日限额、白名单以及 Travel Rule 消息的验证逻辑由当前 API 原型执行，不应视为完整的链上合规控制。
