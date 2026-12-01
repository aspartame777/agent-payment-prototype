const PROFILE_MANDATORY = "IVMS101-MANDATORY";

function buildIvmsPayload({
  originator,
  beneficiary,
  originatingVasp,
  beneficiaryVasp,
  transaction,
  agent
}) {
  return {
    schemaVersion: 1,
    profile: PROFILE_MANDATORY,
    originator: {
      name: originator.name,
      accountRef: originator.accountRef,
      address: originator.address
    },
    beneficiary: {
      name: beneficiary.name,
      accountRef: beneficiary.accountRef,
      address: beneficiary.address
    },
    originatingVasp: {
      vaspId: originatingVasp.vaspId,
      vaspName: originatingVasp.vaspName
    },
    beneficiaryVasp: {
      vaspId: beneficiaryVasp.vaspId,
      vaspName: beneficiaryVasp.vaspName
    },
    transaction: {
      transactionReference: transaction.transactionReference,
      asset: transaction.asset,
      amount: transaction.amount,
      timestamp: transaction.timestamp
    },
    agent: {
      agentId: agent.agentId,
      taskId: agent.taskId,
      mandateVersion: agent.mandateVersion
    }
  };
}

module.exports = { buildIvmsPayload, PROFILE_MANDATORY };
