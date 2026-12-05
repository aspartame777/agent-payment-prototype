# AgentPay

AgentPay 是基于 MSBD5017 课程开发的的本地支付原型项目，实现了 Asset Track 中 Topic 6 的 Travel Rule 记录与 Topic 7 的受限代理付款功能。

委托人先签署付款授权，代理再向商户请求付费 API 的 HTTP 402 报价。两家模拟 VASP 在链下直接交换签名、加密的身份记录。链上合约检查授权、VASP 签名和 Groth16 证明，完成 pUSD 转账，并把 Travel Rule 记录的哈希与付款一起登记。重试沿用原付款标识，已结算付款可以取回原回执。

## 环境要求

- Node.js 和 npm，以及 pnpm。验证环境为 macOS、Node.js 24.22.1 和 pnpm 12.26.0。
- Bash、`curl` 和网页浏览器。重新生成 ZK 证明材料时还需要 `openssl`。
- 本地端口 **3000** 用于网页和 API，**8545** 用于 Hardhat RPC。首次安装依赖或下载 Solidity 0.8.24 编译器时需要联网。

## 安装与编译

在仓库根目录运行：

```bash
pnpm install --frozen-lockfile
npm run compile
```

仓库提供配套的 Groth16 验证合约、WASM、证明密钥和测试向量。正常运行使用这一套材料。若刻意重新生成，请运行 `npm run setup:zk` 并重新部署。该命令会同时更新本地证明材料、生成的验证合约和测试向量。

## 部署和运行本地 Demo

```bash
./start-demo.sh
```

脚本启动 Hardhat（chain ID **31337**），部署 pUSD、授权登记、VASP 登记、证明验证和付款合约，随后启动 API。它还会为 9 位测试委托人预先签署并登记授权。看到就绪提示后打开 [http://127.0.0.1:3000/](http://127.0.0.1:3000/)，保持终端运行。演示按钮可以用本地 Hardhat 测试账户签署和撤销授权，无需浏览器钱包插件。

- **自定义测试支付**。选择委托人、白名单内的收款人和金额。默认授权有 8 个收款选项，单笔上限为 25 pUSD，单日限额为 100 pUSD。单日额度以香港时间划分，按委托人和代币累计。
- **购买 API 报告**。切到该模式，依次点击「获取付款报价（HTTP 402）」「确认付款」和「读取报告」。默认报价为 2 pUSD，收款人为 Finley Rhodes。付款前后都可查看审计，比较同一付款 ID 和 Travel Rule 记录哈希。
- **验证拒付和撤销**。取得报价后可测试无效证明，或撤销授权再尝试提交原报价。重新签署会替换同一委托人的旧授权，当天已用额度继续累计。获取新报价后才能用新授权付款。

按 **Ctrl+C** 停止本次 API 和 Hardhat。再次启动会创建一条新的临时链并重新部署。初始化交易和测试余额可见，业务付款历史从零开始。刷新网页会继续使用当前运行的链。若端口已占用，请确认是否已有一套 Demo 在运行。

## 运行测试

安装依赖后，在项目根目录执行：

```bash
npm test
npm run test:restart
```

`npm test` 使用独立 Hardhat 测试环境，覆盖授权替换、限额、撤销、过期报价、IVMS101 交换、ZK 证明和付款重试。`npm run test:restart` 使用临时本地端口启动独立的 Hardhat 和 API 进程，验证交易广播前中断与节点接收交易后响应丢失。两项均可独立于网页 Demo 执行。

## 代码结构

| 路径 | 内容 |
| --- | --- |
| [`public/`](public) | 浏览器演示、账户界面、支付操作和审计 |
| [`src/`](src) | Node.js API、402 报价、Agent 提交、VASP 交换和本地状态 |
| [`contracts/`](contracts) | 授权登记、VASP 登记、ZK 验证、pUSD 与付款结算 |
| [`circuits/`](circuits)、[`zk-artifacts/`](zk-artifacts) | 客户名册成员资格电路与证明材料 |
| [`schemas/`](schemas)、[`spec/`](spec)、[`verifier/`](verifier) | 付款数据格式与参考核验工具 |
| [`scripts/`](scripts)、[`test/`](test) | 部署、测试授权、故障恢复与评测 |

## 证据与范围

- [技术报告](reports/technical-report.md)、[证明与凭据格式](docs/zk-proof-format-v1.md)、[评测结果](reports/zk-evaluation.md)。
- 网页可导出公开核验凭据。结算后可用 `node verifier/agentpay-verify.js <凭据.json> deployments.json` 对照当前本地链，检查签名和链上记录。VASP 交换的身份明文保留在链下。
- 项目使用合成身份、模拟 VASP 和无实际价值的 pUSD。ZK 证明验证客户名册成员资格，客户身份资料的真实性由登记方负责。主 Demo 运行在本地 Hardhat。仓库另记录了较早版本在本地 HKChain 上的核心结算实测。
