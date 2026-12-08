let challenge;
let settled = false;
let quoteExpired = false;
const reportStatus = document.querySelector("#report-status");
for (const mode of document.querySelectorAll('[name="payment-mode"]')) {
  mode.addEventListener("change", () => {
    const report = mode.value === "report";
    document.querySelector("#payment-form").hidden = report;
    document.querySelector("#report-flow").hidden = !report;
    document.querySelector("#custom-output").hidden = report;
    document.querySelector("#report-output").hidden = !report;
    document.querySelector("#result-heading").textContent = (report ? "API Report Purchase" : "Custom Test Payment") + " · Result and Audit";
  });
}
let key = sessionStorage.agentPayRequest || (sessionStorage.agentPayRequest = crypto.randomUUID());
const principal = document.querySelector("#principal-select");

const quoteReference = document.querySelector("#quote-reference");

const actionButtons = [...document.querySelectorAll(".demo-actions button")];
const quoteActions = new Set(["pay", "invalid", "unlock", "export", "audit"]);
let actionPending = false;
const result = document.querySelector("#result");
async function action(id) {
  if (id === "export") {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([JSON.stringify(challenge,null,2)],{type:"application/json"}));
    link.href=url;
    link.download="agentpay-"+challenge.paymentId+".json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    return {paymentId:challenge.paymentId,status:"Public credential exported"};
  }
  if (id === "new") {
    key = sessionStorage.agentPayRequest = crypto.randomUUID();
    challenge = null;
    settled = false;
    quoteExpired = false;
    reportStatus.textContent = "Waiting for quote";
    quoteReference.hidden = true;
    return {status:"Request a new quote"};
  }
  const restricted = id === "authorize-restricted";
  if (id === "authorize" || restricted || id === "revoke") {
    const demo = await fetch("/api/v1/demo/mandates", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({principalIndex:Number(principal.value),action:id === "revoke" ? "revoke" : "authorize",restricted})
    });
    if (demo.status !== 404) {
      const data = await demo.json();
      if (demo.ok && id !== "revoke") await action("new");
      return data;
    }
    if (!window.ethereum) throw Error("Connect the principal's Ethereum wallet to the local Hardhat network.");
    const profile = restricted ? "&profile=restricted" : "";
    const draft = await (await fetch("/api/v1/mandates?principalIndex="+principal.value+profile)).json();
    const wallet = window.ethereum;
    const [from] = await wallet.request({method:"eth_requestAccounts"});
    if (BigInt(await wallet.request({method:"eth_chainId"})) !== BigInt(draft.domain.chainId) ||
        from.toLowerCase() !== draft.mandate.principal.toLowerCase()) throw Error("Switch to the local chain and principal account "+draft.mandate.principal);
    const tx = id === "revoke" ? draft.revoke : draft.approve;
    if (!tx) throw Error("No registered mandate is available");
    const hash = await wallet.request({method:"eth_sendTransaction",params:[{from,...tx}]});
    let receipt;
    while (!(receipt = await wallet.request({method:"eth_getTransactionReceipt",params:[hash]})))
      await new Promise(resolve=>setTimeout(resolve,500));
    if (BigInt(receipt.status) !== 1n) throw Error("Principal transaction failed");
    if (id === "revoke") return {transactionHash:hash,status:"Mandate revoked"};
    const domainTypes = ["name:string","version:string","chainId:uint256","verifyingContract:address"].map(field=>{
      const [name,type]=field.split(":"); return {name,type};
    });
    const typed = {domain:draft.domain,types:{EIP712Domain:domainTypes,...draft.types},primaryType:"DelegationMandate",message:draft.mandate};
    const signature = await wallet.request({method:"eth_signTypedData_v4",params:[from,JSON.stringify(typed)]});
    const registration = await fetch("/api/v1/mandates",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({principalIndex:Number(principal.value),mandate:draft.mandate,recipients:draft.recipients,signature})});
    if (registration.ok) await action("new");
    return registration.json();
  }
  if (id === "blocked" || id === "limit") {
    const resource = id === "blocked" ? "research-report&recipientIndex=4&testBlockedRecipient=1" : "extended-report&amount=26";
    const quote = await fetch("/api/v1/resource?principalIndex="+principal.value+"&resource="+resource);
    const body = await quote.json();
    if (quote.status !== 402) throw Error(body.message || body.error);
    return (await fetch("/api/v1/settle",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})).json();
  }
  if (id === "issue") {
    const response = await fetch("/api/v1/resource?principalIndex="+principal.value,{headers:{"Idempotency-Key":key}});
    const body = await response.json();
    if (response.status === 410 && !settled) {
      quoteExpired = true;
      reportStatus.textContent = "Quote expired · Start another purchase";
    }
    if (response.status !== 402 || !body.paymentId) throw Error(body.message || body.error);
    if (challenge?.paymentId !== body.paymentId) {
      settled = false;
      reportStatus.textContent = "Quote received · 2 pUSD";
    }
    challenge = body;
    quoteExpired = false;
    quoteReference.textContent = "Current payment ID · " + body.paymentId;
    quoteReference.hidden = false;
    return {status:body.status,paymentId:body.paymentId,travelRulePayloadHash:body.travelRulePayloadHash};
  }
  if (id === "audit") return (await fetch("/api/v1/audit/"+challenge.paymentId)).json();
  if (id === "unlock") {
    const response = await fetch("/api/v1/resource?paymentId="+challenge.paymentId);
    return response.json();
  }
  const body = {...challenge};
  if (id === "invalid") body.complianceProof = "0x";
  const response = await fetch("/api/v1/settle",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  return response.json();
}
function syncActions() {
  principal.disabled = actionPending;
  document.querySelector("#pay").textContent = settled ? "Retry original payment" : "Confirm payment";
  for (const button of actionButtons) {
    const expiredAction = quoteExpired && (button.id === "pay" || button.id === "invalid");
    button.disabled = actionPending || expiredAction || (!challenge && quoteActions.has(button.id)) ||
      (button.id === "unlock" && !settled);
  }
}

principal.addEventListener("change", async () => {
  document.querySelector("#payment-result").hidden = true;
  sessionStorage.agentPayPrincipal = principal.value;
  result.textContent = JSON.stringify(await action("new"), null, 2);
  result.classList.remove("error");
  syncActions();
});

for (const button of actionButtons) {
  button.addEventListener("click", async () => {
    actionPending = true;
    syncActions();
    try {
      const data = await action(button.id);
      if (button.id === "pay" && data.receipt?.settled) {
        settled = true;
        reportStatus.textContent = "Settled · 2 pUSD";
        const audit = await action("audit").catch(() => null);
        if (audit?.submission?.transactionHash) reportStatus.textContent += " · Transaction hash " + audit.submission.transactionHash;
      }
      if (button.id === "audit" && data.status === "SETTLED") settled = true;
      if (button.id === "revoke" && data.status === "Mandate revoked" && !settled) {
        reportStatus.textContent = "Mandate revoked · Cannot request a quote or settle";
      }
      if (data.reason === "InvoiceExpired" && !settled) {
        quoteExpired = true;
        reportStatus.textContent = "Quote expired · Start another purchase";
      }
      result.classList.toggle("error", Boolean(data.error));
      result.textContent = JSON.stringify(data, null, 2);
    } catch (error) {
      result.classList.add("error");
      result.textContent = error instanceof TypeError && button.id === "pay"
        ? "REVIEW · Connection interrupted. Reconnect and retry the original quote, then reconcile the on-chain receipt."
        : error.message;
    } finally {
      actionPending = false;
      syncActions();
      if (["test-transfer", "pay", "authorize", "authorize-restricted", "revoke"].includes(button.id)) refresh();
    }
  });
}

syncActions();
