const proofDashboard = document.body.classList.contains("compliance-dashboard");
const state = { overview: null, accounts: [], payments: [], selectedBlock: null, requestPending: false, refreshTimer: null, idempotencyKey: null, requestFingerprint: null };
const $ = (selector) => document.querySelector(selector);
const short = (value, left = 10, right = 8) => value ? `${value.slice(0, left)}…${value.slice(-right)}` : "—";
const fmtTime = (timestamp) => timestamp ? new Date(timestamp * 1000).toLocaleString("zh-HK", { hour12: false }) : "—";

async function api(path, options = {}) {
  if (proofDashboard) path = path.replace(/^\/api\/(blocks|transactions)/, "/api/v1/$1").replace(/^\/audit\//, "/api/v1/audit/");
  const response = await fetch(path, { headers: { "content-type": "application/json" }, ...options });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message || data.error || `HTTP ${response.status}`), { status: response.status, data });
  return data;
}

function renderOverview(data) {
  state.overview = data;
  $("#network-id").textContent = `Chain ${data.chainId}`;
  $("#metric-block").textContent = Number(data.blockNumber).toLocaleString();
  $("#metric-chain").textContent = `Chain ID ${data.chainId}`;
  const accounts = data.accounts || [];
  const transactionAccounts = accounts.filter((account) =>
    account.roles.includes("PRINCIPAL") || account.roles.includes("RECIPIENT")
  );
  const totalBalance = transactionAccounts.reduce((sum, account) => sum + Number(account.balance), 0);
  $("#metric-total-balance").textContent = `${totalBalance.toLocaleString()} pUSD`;
  $("#agent-address").value = data.authorizedAgent;
  renderAccounts(accounts);
  updatePrincipalAuthorization();
  const badge = $("#connection-badge");
  badge.classList.remove("offline");
  badge.innerHTML = '<span class="live-dot"></span>节点已连接';
  const addressValues = { token: data.token, registry: data.registry, agent: data.authorizedAgent };
  document.querySelectorAll("[data-copy]").forEach((button) => {
    const address = addressValues[button.dataset.copy];
    button.textContent = short(address, 16, 12);
    button.title = address;
  });
}

function roleLabel(roles) {
  const labels = { DEPLOYER: "部署账户", PRINCIPAL: "委托人", AGENT: "代理", RECIPIENT: "收款人", OBSERVER: "观察账户" };
  return roles.map((role) => labels[role] || role).join(" / ");
}

function renderAccounts(accounts) {
  state.accounts = accounts;
  const principalSelect = $("#principal-select");
  const recipientSelect = $("#recipient-select");
  const previousPrincipal = principalSelect.value || (proofDashboard ? sessionStorage.agentPayPrincipal : "");
  const previousRecipient = recipientSelect.value;
  const principals = accounts.filter((account) => account.roles.includes("PRINCIPAL"));
  const recipients = accounts.filter((account) => account.roles.includes("RECIPIENT"));
  const options = (items) => items.map((account) => `<option value="${account.index}">${escapeHtml(account.name)} · ${short(account.address, 8, 6)}</option>`).join("");
  principalSelect.innerHTML = options(principals);
  recipientSelect.innerHTML = options(recipients);
  principalSelect.value = principals.some((account) => String(account.index) === previousPrincipal) ? previousPrincipal : String(principals[0]?.index ?? "");
  recipientSelect.value = recipients.some((account) => String(account.index) === previousRecipient) ? previousRecipient : String(recipients[0]?.index ?? "");
  updateSelectedAddresses();

  $("#account-count").textContent = `${accounts.length} 个账户 · ${accounts.reduce((sum, account) => sum + Number(account.balance), 0).toLocaleString()} pUSD 总余额`;
  const tbody = $("#accounts-body");
  tbody.innerHTML = accounts.length ? accounts.map((account) => `<tr>
    <td>${escapeHtml(account.name)}</td>
    <td>${escapeHtml(roleLabel(account.roles))}</td>
    <td><button class="hash-button account-address" data-address="${escapeHtml(account.address)}" title="${escapeHtml(account.address)}">${short(account.address, 13, 9)}</button></td>
    <td>${Number(account.balance).toLocaleString()} pUSD</td>
  </tr>`).join("") : '<tr><td colspan="4" class="empty-cell">没有可显示的账户</td></tr>';
  tbody.querySelectorAll(".account-address").forEach((button) => button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(button.dataset.address); setToast("账户地址已复制"); }
    catch { setToast(button.dataset.address); }
  }));
}

function updateSelectedAddresses() {
  const principal = state.accounts.find((account) => String(account.index) === $("#principal-select").value);
  const recipientSelect = $("#recipient-select");
  const previousRecipient = recipientSelect.value;
  const policy = state.overview?.principalPolicies?.[$("#principal-select").value];
  const allowed = new Set((policy?.recipients || []).map((address) => address.toLowerCase()));
  const recipients = state.accounts.filter((account) =>
    account.roles.includes("RECIPIENT") && ((!proofDashboard && !allowed.size) || allowed.has(account.address.toLowerCase()))
  );
  recipientSelect.innerHTML = recipients.map((account) => `<option value="${account.index}">${escapeHtml(account.name)} · ${short(account.address, 8, 6)}</option>`).join("");
  recipientSelect.value = recipients.some((account) => String(account.index) === previousRecipient)
    ? previousRecipient
    : String(recipients[0]?.index ?? "");
  const recipient = state.accounts.find((account) => String(account.index) === $("#recipient-select").value);
  $("#principal-address").textContent = principal?.address || "—";
  $("#recipient-address").textContent = recipient?.address || "—";
  const limits = state.overview?.principalPolicies?.[$("#principal-select").value];
  if (limits) {
    ($("#transaction-limit") || $(".readonly-value")).textContent = limits.perTransactionLimit == null ? "待签署授权" : Number(limits.perTransactionLimit) + " pUSD";
    $("#amount-input").max = limits.perTransactionLimit ?? 25;
  }
  const dailyLimit = $("#daily-limit");
  if (dailyLimit) {
    dailyLimit.textContent = limits?.dailyLimit == null ? "待签署授权" : Number(limits.dailyLimit) + " pUSD";
  }
  updatePrincipalAuthorization();
}

function formFingerprint() {
  return JSON.stringify({ amount: $("#amount-input").valueAsNumber, principalIndex: Number($("#principal-select").value),
    recipientIndex: Number($("#recipient-select").value) });
}

function updatePrincipalAuthorization() {
  const principalIndex = $("#principal-select").value;
  const authorization = state.overview?.authorizations?.[principalIndex];
  const auth = $("#authorization-badge");
  const active = Boolean(authorization?.active);
  auth.textContent = active ? "该委托人授权有效" : "待授权、已撤销或已过期";
  auth.classList.toggle("inactive", !active);
  const pendingKey = sessionStorage.getItem("payment:" + formFingerprint());
  $("#submit-button").disabled = state.requestPending || (!active && !pendingKey);
  if (!state.requestPending) $("#submit-button span").textContent = pendingKey ? "查询或恢复原付款" : "提交测试支付";
}

function renderPayments(items) {
  state.payments = items;
  $("#metric-payments").textContent = items.length.toLocaleString();
  $("#payment-count-label").textContent = `最近 ${items.length} 条链上事件`;
  const tbody = $("#payments-body");
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">还没有链上支付记录</td></tr>';
    return;
  }
  tbody.innerHTML = items.map((payment) => `<tr>
    <td><button class="data-link payment-link" data-payment="${payment.paymentId}" title="${payment.paymentId}">${short(payment.paymentId, 12, 6)}</button></td>
    <td>${Number(payment.amount).toLocaleString()} pUSD</td>
    <td><button class="data-link block-link" data-block="${payment.blockNumber}">#${payment.blockNumber}</button></td>
    <td><span class="table-status">已确认</span></td>
    <td><button class="hash-button tx-link" data-tx="${payment.transactionHash}" title="${payment.transactionHash}">${short(payment.transactionHash, 12, 8)}</button></td>
  </tr>`).join("");
  tbody.querySelectorAll(".tx-link").forEach((button) => button.addEventListener("click", () => inspectTransaction(button.dataset.tx)));
  tbody.querySelectorAll(".block-link").forEach((button) => button.addEventListener("click", () => inspectBlock(Number(button.dataset.block))));
  tbody.querySelectorAll(".payment-link").forEach((button) => button.addEventListener("click", () => inspectPayment(button.dataset.payment)));
}

function renderBlocks(items) {
  const tbody = $("#blocks-body");
  $("#block-range").textContent = items.length ? `最新 ${items.length} 个区块` : "等待区块";
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂无区块</td></tr>';
    return;
  }
  tbody.innerHTML = items.map((block) => `<tr>
    <td><button class="data-link block-link" data-block="${block.number}">#${block.number}</button></td>
    <td><button class="hash-button block-hash" data-block="${block.number}" title="${block.hash}">${short(block.hash, 13, 8)}</button></td>
    <td>${block.transactionCount}</td><td>${Number(block.gasUsed).toLocaleString()}</td><td>${fmtTime(block.timestamp)}</td>
  </tr>`).join("");
  tbody.querySelectorAll(".block-link, .block-hash").forEach((button) => button.addEventListener("click", () => inspectBlock(Number(button.dataset.block))));
}

async function refresh() {
  try {
    const [overview, payments, blocks] = proofDashboard ? await Promise.all([api("/api/v1/dashboard"), null, api("/api/blocks?limit=10")]) : await Promise.all([
      api("/api/overview"), api("/api/payments?limit=30"), api("/api/blocks?limit=10")
    ]);
    renderOverview(overview);
    renderPayments(overview.payments || payments.payments);
    renderBlocks(blocks.blocks);
    $("#last-updated").textContent = `更新于 ${new Date().toLocaleTimeString("zh-HK", { hour12: false })}`;
  } catch (error) {
    const badge = $("#connection-badge");
    badge.classList.add("offline");
    badge.innerHTML = '<span class="live-dot"></span>节点不可用';
    $("#last-updated").textContent = error.message;
  }
}

function showDetails(title, hint, fields) {
  $("#inspector-title").textContent = title;
  $("#inspector-hint").textContent = hint;
  $("#inspector-content").innerHTML = `<div class="detail-list">${fields.map(([key, value, emphasis]) => `<div class="detail-row"><span class="detail-key">${key}</span><span class="detail-value${emphasis ? " emphasis" : ""}">${escapeHtml(String(value ?? "—"))}</span></div>`).join("")}</div>`;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

async function inspectBlock(height) {
  $("#inspector-title").textContent = `区块 #${height}`;
  $("#inspector-hint").textContent = "正在从本地节点读取区块字段…";
  try {
    const block = await api(`/api/blocks/${height}`);
    state.selectedBlock = block;
    showDetails(`区块 #${block.number}`, `${block.transactions.length} 笔交易 · ${fmtTime(block.timestamp)}`, [
      ["区块高度", block.number], ["区块哈希", block.hash], ["父区块哈希", block.parentHash],
      ["时间戳", `${block.timestamp} · ${fmtTime(block.timestamp)}`], ["Gas 使用", block.gasUsed], ["Gas 上限", block.gasLimit],
      ["交易数量", block.transactions.length],
      ...block.transactions.map((tx, index) => [`交易 ${index + 1}`, tx.hash])
    ]);
    $("#inspector-content").querySelectorAll(".detail-row").forEach((row, index) => {
      if (index >= 7) {
        row.classList.add("clickable-detail");
        row.addEventListener("click", () => inspectTransaction(block.transactions[index - 7].hash));
      }
    });
  } catch (error) { showDetails("区块读取失败", error.message, []); }
}

async function inspectTransaction(hash) {
  $("#inspector-title").textContent = "交易详情";
  $("#inspector-hint").textContent = "正在读取交易和执行回执…";
  try {
    const tx = await api(`/api/transactions/${hash}`);
    showDetails("交易详情", tx.status === "success" ? "执行成功" : tx.status, [
      ["交易哈希", tx.hash], ["状态", tx.status, tx.status === "success"], ["区块高度", tx.blockNumber ?? "待确认"],
      ["发送方", tx.from], ["接收方 / 合约", tx.to || "合约创建"], ["Nonce", tx.nonce],
      ["原生币金额", `${tx.value} ETH`], ["Gas 使用", tx.gasUsed ?? "—"],
      ["输入数据", tx.data], ["日志数量", tx.logs.length],
      ...tx.logs.slice(0, 4).map((log, index) => [`日志 ${index + 1}`, `${log.address} · ${log.topics.length} topics`])
    ]);
  } catch (error) { showDetails("交易读取失败", error.message, []); }
}

async function inspectPayment(paymentId) {
  $("#inspector-title").textContent = "支付记录";
  $("#inspector-hint").textContent = "读取链上 PaymentRecorded 事件与后端审计。";
  const payment = state.payments.find((item) => item.paymentId === paymentId);
  if (!payment) return;
  let audit = { events: [] };
  try { audit = await api(`/audit/${paymentId}`); } catch {}
  showDetails("支付记录", `${payment.amount} pUSD · 区块 #${payment.blockNumber}`, [
    ["支付 ID", payment.paymentId], ["委托人", payment.principal], ["代理", payment.agent],
    ["收款人", payment.recipient], ["金额", `${payment.amount} pUSD`, true],
    ["Travel Rule 哈希", payment.travelRuleHash], ["授权 ID 哈希", payment.authorizationIdHash],
    ["区块高度", payment.blockNumber], ["交易哈希", payment.transactionHash],
    ["审计状态", audit.status || audit.events?.map((event) => event.type).join(" → ") || "当前服务未保存此支付的审计事件"]
  ]);
}

function setToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  setTimeout(() => toast.classList.remove("visible"), 2400);
}

async function submitSignedPayment(fields, key) {
  const query = new URLSearchParams({...fields, resource:"sandbox-transfer"});
  const quote = await fetch("/api/v1/resource?" + query, {headers:{"Idempotency-Key":key}});
  const challenge = await quote.json();
  if (quote.status !== 402 || !challenge.paymentId) {
    throw Object.assign(Error(challenge.message || challenge.error || "报价失败"), {status:quote.status});
  }
  const settled = await api("/api/v1/settle", {method:"POST", body:JSON.stringify(challenge)});
  if (!settled.receipt?.settled) return settled;
  const audit = await api("/api/v1/audit/" + challenge.paymentId);
  return {...settled.receipt, status:"CONFIRMED", transactionHash:audit.submission.transactionHash,
    travelRuleHash:audit.travelRulePayloadHash, messageId:audit.messageId};
}

$("#payment-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const amount = $("#amount-input").valueAsNumber;
  const button = $("#submit-button");
  const message = $("#form-message");
  const resultPanel = $("#payment-result");
  const requestBody = {
    amount,
    principalIndex: Number($("#principal-select").value),
    recipientIndex: Number($("#recipient-select").value)
  };
  const fingerprint = JSON.stringify(requestBody);
  if (!state.idempotencyKey || state.requestFingerprint !== fingerprint) {
    state.idempotencyKey = sessionStorage.getItem("payment:" + fingerprint) || crypto.randomUUID();
    sessionStorage.setItem("payment:" + fingerprint, state.idempotencyKey);
    state.requestFingerprint = fingerprint;
  }
  state.requestPending = true;
  button.disabled = true;
  button.querySelector("span").textContent = "正在检查并提交…";
  message.textContent = "策略检查 → VASP 消息验证 → 链上交易";
  resultPanel.hidden = true;
  resultPanel.classList.remove("error");
  try {
    const result = proofDashboard ? await submitSignedPayment(requestBody, state.idempotencyKey) : await api("/payments", {
      method: "POST",
      headers: { "Idempotency-Key": state.idempotencyKey },
      body: JSON.stringify(requestBody)
    });
    if (result.status !== "CONFIRMED") {
      resultPanel.textContent = `请求状态 ${result.status}：${result.transactionHash || result.paymentId}。再次提交相同请求将查询同一笔交易，不会重复付款。`;
      resultPanel.hidden = false;
      const labels = { RESERVED: "等待消息确认", ACKED: "消息已确认，等待提交结算",
        PENDING: "等待链上确认", UNKNOWN: "广播结果待核对", REVIEW: "付款证据需要人工核对" };
      message.textContent = labels[result.status] || "付款处理中";
      return;
    }
    sessionStorage.removeItem("payment:" + fingerprint);
    state.idempotencyKey = null;
    state.requestFingerprint = null;
    resultPanel.innerHTML = `<b>支付已确认</b><br>付款委托人：${escapeHtml(result.principal)}<br>收款人：${escapeHtml(result.recipient)}<br>支付 ID：${escapeHtml(result.paymentId)}<br>交易哈希：<button class="hash-button" id="result-tx" title="查看交易详情">${escapeHtml(result.transactionHash)}</button><br>Travel Rule 哈希：${escapeHtml(result.travelRuleHash)}<br>消息 ID：${escapeHtml(result.messageId)}`;
    resultPanel.hidden = false;
    $("#result-tx").addEventListener("click", () => inspectTransaction(result.transactionHash));
    message.textContent = "交易已上链，支付记录与 Travel Rule 哈希已关联。";
    setToast("测试支付成功并已上链");
    await refresh();
    await inspectPayment(result.chainPaymentId || result.paymentId);
  } catch (error) {
    if (error.status && error.status < 500) {
      sessionStorage.removeItem("payment:" + fingerprint);
      state.idempotencyKey = null;
      state.requestFingerprint = null;
    }
    resultPanel.textContent = `支付未完成：${error.data?.error || "请求失败"} · ${error.message}`;
    resultPanel.classList.add("error");
    resultPanel.hidden = false;
    message.textContent = "请求被拒绝或执行失败，查看上方原因。";
    setToast("支付未完成");
    await refresh();
  } finally {
    state.requestPending = false;
    button.querySelector("span").textContent = "提交测试支付";
    updatePrincipalAuthorization();
  }
});

$("#amount-input").addEventListener("input", updatePrincipalAuthorization);
$("#refresh-button").addEventListener("click", refresh);
$("#principal-select").addEventListener("change", updateSelectedAddresses);
$("#recipient-select").addEventListener("change", updateSelectedAddresses);
$("#clear-inspector").addEventListener("click", () => {
  $("#inspector-title").textContent = "链上检查器";
  $("#inspector-hint").textContent = "选择区块或交易，查看原始链上字段。";
  $("#inspector-content").innerHTML = '<div class="inspector-empty"><span>⌕</span><p>点击区块高度或交易哈希<br>加载详细信息</p></div>';
});
document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", async () => {
  const keyMap = { token: "token", registry: "registry", agent: "authorizedAgent" };
  const value = state.overview?.[keyMap[button.dataset.copy]];
  if (!value) return;
  try { await navigator.clipboard.writeText(value); $("#copy-feedback").textContent = "地址已复制"; }
  catch { $("#copy-feedback").textContent = value; }
}));

refresh();
state.refreshTimer = setInterval(refresh, 5000);
