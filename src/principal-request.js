const {ethers} = require("ethers");
const {makeMandate,TYPES} = require("./protocol-v1");

function principalRequest(d, principalIndex, registered) {
  const account = d.testAccounts.find(a=>a.index === principalIndex && a.roles.includes("PRINCIPAL"));
  if (!account) throw Error("Select a configured principal");
  const now = Math.floor(Date.now()/1000);
  const recipients = [d.testAccounts.find(a=>a.index === 3).address];
  const mandate = makeMandate({principal:account.address,agent:d.authorizedAgent,token:d.token,
    perTransactionLimit:25000000,dailyLimit:100000000,validFrom:now-60,validUntil:now+3600,nonce:now,
    recipients});
  const actions = new ethers.Interface(["function approve(address,uint256)","function revokeMandate(bytes32)"]);
  return {mandate,recipients,domain:{name:"AgentPay",version:"1",chainId:d.chainId,verifyingContract:d.delegationRegistry},
    types:{DelegationMandate:TYPES.DelegationMandate},
    approve:{to:d.token,data:actions.encodeFunctionData("approve",[d.agentPayPayment,mandate.dailyLimit])},
    revoke:registered && {to:d.delegationRegistry,data:actions.encodeFunctionData("revokeMandate",[registered.mandateHash])}};
}
module.exports = {principalRequest};
