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
  badge.innerHTML = '<span class="live-dot"></span>Node connected';
  const addressValues = { token: data.token, registry: data.registry, agent: data.authorizedAgent };
  document.querySelectorAll("[data-copy]").forEach((button) => {
    const address = addressValues[button.dataset.copy];
    button.textContent = short(address, 16, 12);
    button.title = address;
  });
}

function roleLabel(roles) {
  const labels = { DEPLOYER: "Deployer", PRINCIPAL: "Principal", AGENT: "Agent", RECIPIENT: "Recipient", OBSERVER: "Observer" };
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

  $("#account-count").textContent = `${accounts.length} accounts · ${accounts.reduce((sum, account) => sum + Number(account.balance), 0).toLocaleString()} pUSD total`;
  const tbody = $("#accounts-body");
  tbody.innerHTML = accounts.length ? accounts.map((account) => `<tr>
    <td>${escapeHtml(account.name)}</td>
    <td>${escapeHtml(roleLabel(account.roles))}</td>
    <td><button class="hash-button account-address" data-address="${escapeHtml(account.address)}" title="${escapeHtml(account.address)}">${short(account.address, 13, 9)}</button></td>
    <td>${Number(account.balance).toLocaleString()} pUSD</td>
  </tr>`).join("") : '<tr><td colspan="4" class="empty-cell">No accounts to display</td></tr>';
  tbody.querySelectorAll(".account-address").forEach((button) => button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(button.dataset.address); setToast("Account address copied"); }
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
  ($("#transaction-limit") || $(".readonly-value")).textContent = limits.perTransactionLimit == null ? "Mandate required" : Number(limits.perTransactionLimit) + " pUSD";
    $("#amount-input").max = limits.perTransactionLimit ?? 25;
  }
  const dailyLimit = $("#daily-limit");
  if (dailyLimit) {
  dailyLimit.textContent = limits?.dailyLimit == null ? "Mandate required" : Number(limits.dailyLimit) + " pUSD";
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
  auth.textContent = active ? "Principal mandate active" : "Authorization required, revoked, or expired";
  auth.classList.toggle("inactive", !active);
  const pendingKey = sessionStorage.getItem("payment:" + formFingerprint());
  $("#submit-button").disabled = state.requestPending || (!active && !pendingKey);
  if (!state.requestPending) $("#submit-button span").textContent = pendingKey ? "Query or recover original payment" : "Submit test payment";
}

function renderPayments(items) {
  state.payments = items;
  $("#metric-payments").textContent = items.length.toLocaleString();
  $("#payment-count-label").textContent = `Latest ${items.length} on-chain events`;
  const tbody = $("#payments-body");
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No on-chain payments yet</td></tr>';
    return;
  }
  tbody.innerHTML = items.map((payment) => `<tr>
    <td><button class="data-link payment-link" data-payment="${payment.paymentId}" title="${payment.paymentId}">${short(payment.paymentId, 12, 6)}</button></td>
    <td>${Number(payment.amount).toLocaleString()} pUSD</td>
    <td><button class="data-link block-link" data-block="${payment.blockNumber}">#${payment.blockNumber}</button></td>
    <td><span class="table-status">Confirmed</span></td>
    <td><button class="hash-button tx-link" data-tx="${payment.transactionHash}" title="${payment.transactionHash}">${short(payment.transactionHash, 12, 8)}</button></td>
  </tr>`).join("");
  tbody.querySelectorAll(".tx-link").forEach((button) => button.addEventListener("click", () => inspectTransaction(button.dataset.tx)));
  tbody.querySelectorAll(".block-link").forEach((button) => button.addEventListener("click", () => inspectBlock(Number(button.dataset.block))));
  tbody.querySelectorAll(".payment-link").forEach((button) => button.addEventListener("click", () => inspectPayment(button.dataset.payment)));
}

function renderBlocks(items) {
  const tbody = $("#blocks-body");
  $("#block-range").textContent = items.length ? `Latest ${items.length} blocks` : "Waiting for blocks";
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No blocks available</td></tr>';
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
    $("#last-updated").textContent = `Updated ${new Date().toLocaleTimeString("en-HK", { hour12: false })}`;
  } catch (error) {
    const badge = $("#connection-badge");
    badge.classList.add("offline");
    badge.innerHTML = '<span class="live-dot"></span>Node unavailable';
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
  $("#inspector-title").textContent = `Block #${height}`;
  $("#inspector-hint").textContent = "Loading block fields from the local node…";
  try {
    const block = await api(`/api/blocks/${height}`);
    state.selectedBlock = block;
    showDetails(`Block #${block.number}`, `${block.transactions.length} transactions · ${fmtTime(block.timestamp)}`, [
      ["Block height", block.number], ["Block hash", block.hash], ["Parent hash", block.parentHash],
      ["Timestamp", `${block.timestamp} · ${fmtTime(block.timestamp)}`], ["Gas used", block.gasUsed], ["Gas limit", block.gasLimit],
      ["Transaction count", block.transactions.length],
      ...block.transactions.map((tx, index) => [`Transaction ${index + 1}`, tx.hash])
    ]);
    $("#inspector-content").querySelectorAll(".detail-row").forEach((row, index) => {
      if (index >= 7) {
        row.classList.add("clickable-detail");
        row.addEventListener("click", () => inspectTransaction(block.transactions[index - 7].hash));
      }
    });
  } catch (error) { showDetails("Block load failed", error.message, []); }
}

async function inspectTransaction(hash) {
  $("#inspector-title").textContent = "Transaction Details";
  $("#inspector-hint").textContent = "Loading transaction and receipt…";
  try {
    const tx = await api(`/api/transactions/${hash}`);
    showDetails("Transaction Details", tx.status === "success" ? "Executed successfully" : tx.status, [
      ["Transaction hash", tx.hash], ["Status", tx.status, tx.status === "success"], ["Block height", tx.blockNumber ?? "Pending"],
      ["Sender", tx.from], ["Recipient / contract", tx.to || "Contract creation"], ["Nonce", tx.nonce],
      ["Native value", `${tx.value} ETH`], ["Gas used", tx.gasUsed ?? "—"],
      ["Input data", tx.data], ["Log count", tx.logs.length],
      ...tx.logs.slice(0, 4).map((log, index) => [`Log ${index + 1}`, `${log.address} · ${log.topics.length} topics`])
    ]);
  } catch (error) { showDetails("Transaction load failed", error.message, []); }
}

async function inspectPayment(paymentId) {
  $("#inspector-title").textContent = "Payment Record";
  $("#inspector-hint").textContent = "Read the on-chain PaymentRecorded event and backend audit.";
  const payment = state.payments.find((item) => item.paymentId === paymentId);
  if (!payment) return;
  let audit = { events: [] };
  try { audit = await api(`/audit/${paymentId}`); } catch {}
  showDetails("Payment Record", `${payment.amount} pUSD · Block #${payment.blockNumber}`, [
    ["Payment ID", payment.paymentId], ["Principal", payment.principal], ["Agent", payment.agent],
    ["Recipient", payment.recipient], ["Amount", `${payment.amount} pUSD`, true],
    ["Travel Rule hash", payment.travelRuleHash], ["Authorization ID hash", payment.authorizationIdHash],
    ["Block height", payment.blockNumber], ["Transaction hash", payment.transactionHash],
    ["Audit status", audit.status || audit.events?.map((event) => event.type).join(" → ") || "No audit events are stored for this payment"]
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
    throw Object.assign(Error(challenge.message || challenge.error || "Quote request failed"), {status:quote.status});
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
  button.querySelector("span").textContent = "Checking and submitting…";
  message.textContent = "Policy checks → VASP verification → on-chain transaction";
  resultPanel.hidden = true;
  resultPanel.classList.remove("error");
  try {
    const result = proofDashboard ? await submitSignedPayment(requestBody, state.idempotencyKey) : await api("/payments", {
      method: "POST",
      headers: { "Idempotency-Key": state.idempotencyKey },
      body: JSON.stringify(requestBody)
    });
    if (result.status !== "CONFIRMED") {
      resultPanel.textContent = `Request status ${result.status}: ${result.transactionHash || result.paymentId}. Retrying the same request queries the same transaction and does not create another payment.`;
      resultPanel.hidden = false;
      const labels = { RESERVED: "Waiting for VASP acknowledgement", ACKED: "Message acknowledged, waiting to settle",
        PENDING: "Waiting for on-chain confirmation", UNKNOWN: "Broadcast result needs reconciliation", REVIEW: "Payment evidence needs manual review" };
      message.textContent = labels[result.status] || "Payment processing";
      return;
    }
    sessionStorage.removeItem("payment:" + fingerprint);
    state.idempotencyKey = null;
    state.requestFingerprint = null;
    resultPanel.innerHTML = `<b>Payment confirmed</b><br>Principal: ${escapeHtml(result.principal)}<br>Recipient: ${escapeHtml(result.recipient)}<br>Payment ID: ${escapeHtml(result.paymentId)}<br>Transaction hash: <button class="hash-button" id="result-tx" title="View transaction details">${escapeHtml(result.transactionHash)}</button><br>Travel Rule hash: ${escapeHtml(result.travelRuleHash)}<br>Message ID: ${escapeHtml(result.messageId)}`;
    resultPanel.hidden = false;
    $("#result-tx").addEventListener("click", () => inspectTransaction(result.transactionHash));
    message.textContent = "The transaction is on chain and linked to the Travel Rule hash.";
    setToast("Test payment confirmed on chain");
    await refresh();
    await inspectPayment(result.chainPaymentId || result.paymentId);
  } catch (error) {
    if (error.status && error.status < 500) {
      sessionStorage.removeItem("payment:" + fingerprint);
      state.idempotencyKey = null;
      state.requestFingerprint = null;
    }
    resultPanel.textContent = `Payment not completed: ${error.data?.error || "Request failed"} · ${error.message}`;
    resultPanel.classList.add("error");
    resultPanel.hidden = false;
    message.textContent = "The request was rejected or failed; see the reason above.";
    setToast("Payment not completed");
    await refresh();
  } finally {
    state.requestPending = false;
    button.querySelector("span").textContent = "Submit test payment";
    updatePrincipalAuthorization();
  }
});

$("#amount-input").addEventListener("input", updatePrincipalAuthorization);
$("#refresh-button").addEventListener("click", refresh);
$("#principal-select").addEventListener("change", updateSelectedAddresses);
$("#recipient-select").addEventListener("change", updateSelectedAddresses);
$("#clear-inspector").addEventListener("click", () => {
  $("#inspector-title").textContent = "On-Chain Inspector";
  $("#inspector-hint").textContent = "Select a block or transaction to inspect raw on-chain fields.";
  $("#inspector-content").innerHTML = '<div class="inspector-empty"><span>⌕</span><p>Click a block height or transaction hash<br>to load details</p></div>';
});
document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", async () => {
  const keyMap = { token: "token", registry: "registry", agent: "authorizedAgent" };
  const value = state.overview?.[keyMap[button.dataset.copy]];
  if (!value) return;
  try { await navigator.clipboard.writeText(value); $("#copy-feedback").textContent = "Address copied"; }
  catch { $("#copy-feedback").textContent = value; }
}));

refresh();
state.refreshTimer = setInterval(refresh, 5000);
